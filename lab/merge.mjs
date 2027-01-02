// merge.mjs ROOT OUT strip|hash|name|all FILES...: the repo's merge, or the same merge that keeps Bun's hash, hash and name, or every path.
import { readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
const [, , ROOT, out, mode, ...files] = process.argv
const src = join(ROOT, 'config/scripts/desktop-build/bun-aot-order-file.mjs')
let text = readFileSync(src, 'utf8')
const from = "'$1 - $2'"
if (!text.includes(from)) throw new Error('merge changed')
if (mode === 'hash') text = text.replace(from, "(all, head, at) => all.replace(/^(\\S+ \\S+ \\S+ \\d+:\\d+).*$/, '$1')")
if (mode === 'name') text = text.replace(from, '(all) => all')
if (mode === 'all') text = text.replace('function isPortableOrderPath(value) {', 'function isPortableOrderPath(value) {\n  return true')
const tmp = `${out}.merge.mjs`
writeFileSync(tmp, text)
console.log(mode, JSON.stringify((await import(tmp)).mergePortableAotOrderFiles(files, out)))
rmSync(tmp)
