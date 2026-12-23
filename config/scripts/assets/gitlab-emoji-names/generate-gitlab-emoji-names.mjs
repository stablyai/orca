// Regenerates GitLab's emoji names (name -> emoji) for the GitLab item dialog's Markdown.
// Usage: node config/scripts/assets/gitlab-emoji-names/generate-gitlab-emoji-names.mjs <checkout>
// <checkout> is the tanuki_emoji gem (gitlab.com/gitlab-org/ruby/gems/tanuki_emoji, MIT), whose
// index GitLab's Markdown emoji filter looks names up in. Needs Ruby; the gem has no runtime
// dependencies. The committed JSON came from 0.13.0 (2c790fc), the version GitLab's Gemfile.lock pins.
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  decodeGitLabEmojiNames,
  SKIN_TONE_NAMES,
  skinToneEmoji
} from '../../../../src/renderer/src/components/gitlab-item-dialog/gitlab-emoji-names.ts'

const outputPath = fileURLToPath(
  new URL(
    '../../../../src/renderer/src/components/gitlab-item-dialog/gitlab-emoji-names.json',
    import.meta.url
  )
)
// The names GitLab's alpha_code_pattern matches, each with the glyph it draws, as [name, emoji]
// pairs so names such as 100 keep the gem's order.
const DUMP_NAME_INDEX =
  'puts JSON.generate(TanukiEmoji.index.instance_variable_get(:@name_index).map { |name, emoji| [name, emoji.codepoints] })'

function readNameIndex(checkout) {
  const dump = execFileSync(
    'ruby',
    ['-I', join(checkout, 'lib'), '-rjson', '-rtanuki_emoji', '-e', DUMP_NAME_INDEX],
    { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
  )
  return new Map(JSON.parse(dump))
}

// Lists each emoji once with its names; a name whose five skin tones follow the usual pattern
// carries a tone mark instead of listing them.
function encode(names) {
  const marks = new Map()
  const derived = new Set()
  for (const [name, emoji] of names) {
    for (const [mark, toneName] of Object.entries(SKIN_TONE_NAMES)) {
      const tones = [0, 1, 2, 3, 4].map((tone) => toneName(name, tone))
      if (tones.every((tone, index) => names.get(tone) === skinToneEmoji(emoji, index))) {
        marks.set(name, (marks.get(name) ?? '') + mark)
        tones.forEach((tone) => derived.add(tone))
      }
    }
  }
  const byEmoji = {}
  for (const [name, emoji] of names) {
    if (!derived.has(name)) {
      byEmoji[emoji] = byEmoji[emoji] ? `${byEmoji[emoji]} ` : ''
      byEmoji[emoji] += name + (marks.get(name) ?? '')
    }
  }
  return byEmoji
}

const checkout = process.argv[2]
if (!checkout) {
  throw new Error('Pass the path to a tanuki_emoji checkout')
}
const names = readNameIndex(checkout)
const data = encode(names)
const decoded = decodeGitLabEmojiNames(data)
const mismatch = [...names].find(([name, emoji]) => decoded.get(name) !== emoji)
if (decoded.size !== names.size || mismatch) {
  throw new Error(`Encoded names do not round-trip: ${mismatch?.[0] ?? decoded.size}`)
}
const json = `${JSON.stringify(data, null, 2)}\n`
writeFileSync(outputPath, json)
console.log(`${names.size} names, ${Buffer.byteLength(json)} bytes`)
