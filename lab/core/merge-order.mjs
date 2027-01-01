/* merge-order.mjs DIR OUT: as the existing recorders do it, smallest process first and the core last. */
import fs from 'node:fs'
import { assertUsableDesktopOrder, mergePortableAotOrderFiles } from '../../config/scripts/desktop-build/bun-aot-order-file.mjs'
const [, , dir, out] = process.argv
const files = fs.readdirSync(dir).map((f) => `${dir}/${f}`).sort((a, b) => fs.statSync(a).size - fs.statSync(b).size)
for (const f of files) {
  const t = fs.readFileSync(f, 'utf8'), mods = new Map([...t.matchAll(/^M (\d+) (.*)$/gm)].map((m) => [m[1], m[2]])), fns = [...t.matchAll(/^F (\d+) /gm)].map((m) => mods.get(m[1]))
  console.log(f, 'functions', fns.length, 'outside the repository', fns.filter((p) => !p || p.startsWith('..') || p.startsWith('/')).length)
}
console.log(mergePortableAotOrderFiles(files, out)); assertUsableDesktopOrder(out)
if (!/^F \d+ /m.test(fs.readFileSync(files.at(-1), 'utf8')) || fs.statSync(files.at(-1)).size < 200000) throw new Error('no profile from the core')
