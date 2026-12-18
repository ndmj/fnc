import * as acorn from "acorn";
import * as walk from "acorn-walk";

import pkg from "./package.json" with { type: "json" };

function _normalizeFunctionString(str) {
  str = str.trim();
  
  // If it's a shorthand class/object method (e.g. "add(a) { ... }"), 
  // wrap it so Acorn can parse it cleanly as a regular function expression.
  if (/^[a-zA-Z0-9_$]+\s*\([^)]*\)\s*\{/.test(str)) {
    return str.replace(/^([a-zA-Z0-9_$]+)\s*\(/, 'function $1(');
  }
  
  return str;
}

function _extractImpurities(str) {
  const ast = acorn.parse(str, {
    ecmaVersion: 2022,
    allowReturnOutsideFunction: true,
  });

  const declared = new Set();
  const referenced = new Set();

  walk.ancestor(ast, {
    VariableDeclarator(node) {
      if (node.id.type === "Identifier") declared.add(node.id.name);
    },
    FunctionDeclaration(node) {
      if (node.id) declared.add(node.id.name);
      node.params.forEach((p) => {
        if (p.type === "Identifier") declared.add(p.name);
      });
    },
    ArrowFunctionExpression(node) {
      node.params.forEach((p) => {
        if (p.type === "Identifier") declared.add(p.name);
      });
    },
    Identifier(node, state, ancestors) {
      const parent = ancestors[ancestors.length - 2];
      const isPropertyKey =
        parent &&
        parent.type === "MemberExpression" &&
        parent.property === node &&
        !parent.computed;
      const isDeclaration =
        parent && parent.type === "VariableDeclarator" && parent.id === node;

      if (!isPropertyKey && !isDeclaration) {
        referenced.add(node.name);
      }
    },
  });

  const impurities = [];
  const builtins = new Set();

  for (const name of referenced) {
    // It's an impurity IF:
    // 1. It wasn't declared locally (params, let, const inside the function)
    // 2. It doesn't exist on globalThis (like Math, console, undefined)
    if (!declared.has(name)) {
        if (name in globalThis) {
          builtins.add(name); // It's a builtin/global API
        } else {
          impurities.push(name); // It's a custom user binding
        }
      }
  }

  return { impurities, builtins: Array.from(builtins) };
}

export function serialize(func) {
  const code = _normalizeFunctionString(func.toString());
  console.log(code)
  const impurities = _extractImpurities(code);

  return JSON.stringify({
    type: "SerializedFunction",
    version: pkg.version,
    code: code,
    impurities: impurities.impurities,
    builtins: impurities.builtins,
    metadata: {
      createdAt: new Date().toISOString(),
    },
  });
}

export function deserialize(str) {
  let payload;
  try {
    const parsed = JSON.parse(str);
    if (parsed.type === "SerializedFunction" && parsed.version <= pkg.version) {
      payload = parsed;
    } else {
      throw new Error(
        "[fnc] Passed wrong type or SerializedFunction that was serialized with a newer fnc version!",
      );
    }
  } catch (err) {
    throw err;
  }

  // Internal storage for bound variables
  let boundScope = {};

  // Define the core executable function
  const func = async (...args) => {
    // Automatically use the stored boundScope combined with any per-call overrides
    for (const impurity of payload.impurities) {
      if (!(impurity in boundScope)) {
        throw new Error(
          `[fnc] Missing required binding: "${impurity}". Use .with() to bind it.`,
        );
      }
    }

    const asyncExecutor = new Function(
      "bindings",
      "args",
      `
        return (async () => {
          const scopeProxy = new Proxy(bindings, {
            get(target, prop) {
              // If the property is a Symbol (e.g. Symbol.iterator), ignore our custom lookup
              if (typeof prop === 'symbol') {
                return target[prop];
              }
                      
              if (prop in target) return target[prop];
              if (prop in globalThis) return globalThis[prop];
              
              throw new ReferenceError(\`\${prop} is not defined\`);
            }
          });
  
          with (scopeProxy) {
            const userFunction = ${payload.code};
            return await userFunction(...args);
          }
        })();
      `,
    );

    return await asyncExecutor(boundScope, args);
  };

  // Attach metadata properties
  func.impurities = payload.impurities;
  func.builtins = payload.builtins;
  func.metadata = payload.metadata;

  func.missingBuiltins = payload.builtins.filter(b => !(b in globalThis));
    
  if (func.missingBuiltins.length > 0) {
    console.warn(`[fnc] This function relies on built-ins missing from this environment: ${func.missingBuiltins.join(', ')}`);
  }

  // Method to inject/accumulate scope state
  func.with = function (newBindings = {}) {
    Object.assign(boundScope, newBindings);
    return func;
  };

  // Method to remove injected scope
  func.without = function (keys) {
    if (typeof keys === "string") {
      delete boundScope[keys];
    } else if (Array.isArray(keys)) {
      keys.forEach((k) => delete boundScope[k]);
    } else if (keys === undefined) {
      // Clear the entire scope if called with no arguments
      for (const k in boundScope) delete boundScope[k];
    }
    return func;
  };

  // Helper to check wether all requirements have been fullfilled
  func.canExecute = function () {
    return (payload.impurities.every((imp) => imp in boundScope) && func.missingBuiltins.every((bin) => bin in boundScope));
  };

  // Helper to see what's still missing
  func.getMissing = function () {
    const missingImpurities = payload.impurities.filter((imp) => !(imp in boundScope));
    const missingBuiltins = func.missingBuiltins.filter((bin) => !(bin in boundScope));
    
    return [...missingImpurities, ...missingBuiltins];
  };

  // Helper to see what was provided
  func.getScope = function () {
    return boundScope;
  };

  return func;
}
