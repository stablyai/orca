// LAB ONLY. inputs.mjs <ConPTY folder> <Linux recordings folder> <out.json>
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const [win, linux, out] = process.argv.slice(2),
  all = {}
const KEPT = 1_900_000
for (const f of readdirSync(win).filter((name) => name.endsWith('.json'))) {
  const parts = JSON.parse(readFileSync(join(win, f), 'utf8')).parts
  if (!parts?.[0]?.base) {
    console.log('not overflowed:', f)
    continue
  }
  const text = parts.flatMap((part) => part.records.map((r) => r.data ?? '')).join('')
  all[`win-${f.slice(0, -5)}`] = { base: parts[0].base, text }
}
for (const f of readdirSync(linux).filter((name) => name.endsWith('.vt'))) {
  let text = readFileSync(join(linux, f), 'utf8')
  if (text.length < 20_000) {
    throw new Error(`too little output: ${f}`)
  }
  while (text.length < KEPT) {
    text += text
  }
  const from = text.indexOf('\n', text.length - KEPT) + 1
  all[`linux-${f.slice(0, -3)}`] = { base: null, text: text.slice(from) }
}
let quiet = ''
for (let i = 0; quiet.length < KEPT; i++) {
  quiet += `\x1b[32mline ${i}\x1b[39m of a build log with some words in it\r\n`
}
let styles = ''
for (let i = 0; styles.length < KEPT; i++) {
  styles += `\x1b[38;2;${i % 200};9;9mline ${i} of a build log with some words in it\r\n`
}
const late = quiet.indexOf('\n', 24_000) + 1
all['made-quiet'] = { base: null, text: quiet }
all['made-late'] = { base: null, text: `${quiet.slice(0, late)}\x1b[A${quiet.slice(late)}` }
all['made-styles'] = { base: null, text: styles }
for (const [name, { text }] of Object.entries(all)) {
  console.log(name, text.length)
}
writeFileSync(out, JSON.stringify(all))
