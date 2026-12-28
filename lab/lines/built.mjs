// LAB ONLY. Which built files hold xterm's line class, and does its constructor set both sparse fields?
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
const one = process.argv[2] === '--one'
const files = (p) =>
  statSync(p).isDirectory()
    ? readdirSync(p).flatMap((f) => files(join(p, f)))
    : /\.[cm]?js$/.test(p)
      ? [p]
      : []
const FIELD = String.raw`_combined\s*=\s*(?:void 0|undefined)[,;]\s*this\._extendedAttrs\s*=\s*(?:void 0|undefined)`
// The class is recognised by its constructor: these fields are set together only there.
const START = String.raw`_compactFg\s*=\s*0[,;]\s*this\._compactBg\s*=\s*0[,;]\s*`
const NEXT = String.raw`this\._cacheValid\s*=\s*(?:false|!1)[,;]\s*this\._cache\s*=\s*`
let bad = 0,
  seen = 0
const dirs = one
  ? process.argv.slice(3)
  : readdirSync(process.argv[2]).map((f) => join(process.argv[2], f))
for (const dir of dirs) {
  for (const f of files(dir)) {
    const s = readFileSync(f, 'utf8')
    const with_ = [...s.matchAll(new RegExp(`${START}this\\.${FIELD}[,;]\\s*${NEXT}`, 'g'))].length
    const without = [...s.matchAll(new RegExp(START + NEXT, 'g'))].length
    if (with_ + without) {
      seen++
      console.log(f, `set at creation in ${with_} copies, left out in ${without}`)
      const fixed = one || /(^|[/-])fix([./]|$)/.test(f.slice(process.argv[2].length))
      bad += fixed ? without : with_
    }
  }
}
console.log(seen, 'files hold the class;', bad, 'copies are not as expected')
process.exit(seen && !bad ? 0 : 1)
