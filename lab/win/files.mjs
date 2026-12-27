// LAB ONLY: entry-by-entry comparison of the two built server packages, plus sizes.
import { readdirSync, statSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { zstdCompressSync, constants } from 'node:zlib'
const [T, v, target] = process.argv.slice(2)
const list = (k) => {
  const m = new Map(),
    root = join(T, `${v}-${k}`)
  for (const base of [root, join(root, 'targets', target)]) {
    for (const f of readdirSync(base, { recursive: true })) {
      const p = join(base, f),
        n = f.replaceAll('\\', '/')
      if (statSync(p).isFile() && !(base === root && n.startsWith('targets/')))
        m.set(n, [statSync(p).size, p])
    }
  }
  return m
}
const n = list('node'),
  b = list('bun')
const total = (m) => [...m.values()].reduce((a, [s]) => a + s, 0)
const zst = (m) => {
  const all = Buffer.concat([...m.values()].map(([, p]) => readFileSync(p)))
  return zstdCompressSync(all, {
    params: {
      [constants.ZSTD_c_compressionLevel]: 19,
      [constants.ZSTD_c_enableLongDistanceMatching]: 1
    }
  }).length
}
for (const [k, m] of [
  ['node', n],
  ['bun', b]
])
  console.log(`SIZE ${target} ${k} files=${m.size} bytes=${total(m)} zstd19=${zst(m)}`)
const only = (x, y, l) =>
  [...x]
    .filter(([f]) => !y.has(f))
    .sort()
    .forEach(([f, [s]]) => console.log(`ONLY-${l} ${s} ${f}`))
only(n, b, 'NODE')
only(b, n, 'BUN')
let same = 0
for (const [f, [, p]] of n)
  if (b.has(f))
    readFileSync(p).equals(readFileSync(b.get(f)[1]))
      ? same++
      : console.log(`DIFFERS ${f} node=${statSync(p).size} bun=${b.get(f)[0]}`)
console.log(`SAME ${same}`)
if (
  ![...b.keys()].some((f) => /agent-browser/.test(f)) ||
  ![...n.keys()].some((f) => /agent-browser/.test(f))
) {
  console.log('BROWSER DRIVER MISSING')
  process.exit(1)
}
