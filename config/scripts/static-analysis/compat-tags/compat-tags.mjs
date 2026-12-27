// Reads `COMPAT(<name>): <why>; remove once <condition>.` comments, the record of code kept for older versions.

const TAG = /COMPAT\(([^),]+)/g
const COMMENT_LINE = /^\s*(?:\/\/|\*(?!\/))\s?/
const CONDITION =
  /\bremoved? (?:when|once|after|with)\b.*?(?=\.(?:\s|$)|$)|\brevisit \**\d{4}-\d{2}-\d{2}/i

/** The rest of the comment a tag stands in, up to the next tag, on one line. */
function noteAfter(text) {
  const [first, ...rest] = text.split('\n')
  const end = rest.findIndex((line) => !COMMENT_LINE.test(line) || line.includes('COMPAT('))
  const more = rest.slice(0, end === -1 ? undefined : end)
  return [first, ...more.map((line) => line.replace(COMMENT_LINE, ''))]
    .join(' ')
    .replace(/\*\/.*/, '')
}

/** Per tag name: how many tags it has, what they say, and the first condition for removal found in them. */
export function readCompatTags(sources) {
  const tags = new Map()
  for (const text of sources.values()) {
    for (const match of text.matchAll(TAG)) {
      const name = match[1].trim()
      const tag = tags.get(name) ?? { name, count: 0, notes: [], condition: undefined }
      const note = noteAfter(text.slice(match.index + 'COMPAT('.length))
      tag.count++
      tag.notes.push(note)
      tag.condition ??= CONDITION.exec(note)?.[0].trim()
      tags.set(name, tag)
    }
  }
  return tags
}
