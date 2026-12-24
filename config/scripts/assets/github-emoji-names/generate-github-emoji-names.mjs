// Pass a checkout of github.com/github/gemoji (MIT); the committed JSON came from fadaeaf.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const checkout = process.argv[2]
if (!checkout) {
  throw new Error('Pass the path to a gemoji checkout')
}
const index = JSON.parse(readFileSync(join(checkout, 'db', 'emoji.json'), 'utf8'))
const data = Object.fromEntries(index.map(({ emoji, aliases }) => [emoji, aliases.join(' ')]))
const json = `${JSON.stringify(data, null, 2)}\n`
writeFileSync(
  new URL(
    '../../../../src/renderer/src/components/github/github-emoji-names.json',
    import.meta.url
  ),
  json
)
console.log(`${index.length} emoji, ${Buffer.byteLength(json)} bytes`)
