import * as fnc from "./index.mjs"
import * as fs from 'fs';

globalThis.TEST = 5;

let serialized = fnc.serialize(a => { return a + b + c + Math.random() + TEST; })
// let serialized = fnc.serialize(function addition(a) { return a + b + c + Math.random() + TEST; })
// class Addition {
//   static addition(a) { return a + b + c + Math.random() + TEST; }
//   add(a) {
//     return a + b + c + Math.random() + TEST;
//   }
// }
// let serialized = fnc.serialize(Addition.addition)
// let serialized = fnc.serialize(new Addition().add)
fs.writeFileSync('test.json', serialized);

delete globalThis.TEST;

let string = fs.readFileSync('test.json');
let deserialized = fnc.deserialize(string);
let b = 192;
deserialized.with({ b });
console.log(deserialized.canExecute());
console.log(deserialized.getScope());
console.log(deserialized.getMissing());

b = 0;

deserialized.with({ b, c: 2, TEST: 3 });
console.log(deserialized.canExecute());
console.log(deserialized.getScope());
console.log(deserialized.getMissing());

console.log(deserialized.builtins)

deserialized(0).then(console.log)