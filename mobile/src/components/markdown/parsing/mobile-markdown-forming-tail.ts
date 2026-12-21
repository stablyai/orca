import type { Token } from '../blocks/mobile-markdown-code-nodes'

/** A table row once quote markers and indentation are off, before a delimiter row makes it one. */
const PIPE_ROW = /^\|/
/** A list item's or heading's marker with no word after it yet: `-`, `2.`, `##`, `- [ ]`, `1. **`. */
const BARE_MARKER = /^(?:[-*+]|\d{1,9}[.)]|#{1,6})(?:[ \t]+\[[ xX]?\]?)?[ \t*_`~]*$/
/** What a line holds inside quotes and lists. */
const unquoted = (line: string): string => line.replace(/^\s*(?:>\s?)*\s*/, '')

/** The last block's lines without what would draw raw before it forms: a paragraph's trailing
 *  pipe rows, until their delimiter row turns them into a table, and a list item or `#` heading
 *  with no word yet. The parser's own block for the last line decides, so code, a rule (`***`)
 *  and a setext heading stay at any depth. Growing text only. `tokens` are the block's, with
 *  maps in the source's lines; `lines` start at source line `offset`. */
export function withoutFormingTail(
  lines: string[],
  tokens: readonly Token[],
  offset: number
): string[] {
  let end = lines.length
  while (end > 0 && lines[end - 1]!.trim() === '') {
    end -= 1
  }
  const lastLine = offset + end - 1
  // Block openers come before what they hold, so the last one covering the line is the deepest.
  const holder = tokens.findLast(
    (token) =>
      token.type !== 'inline' &&
      token.nesting !== -1 &&
      token.map &&
      token.map[0] <= lastLine &&
      lastLine < token.map[1]
  )
  if (!holder || end === 0) {
    return lines
  }
  if (holder.type === 'paragraph_open') {
    let start = end
    while (start > holder.map![0] - offset && PIPE_ROW.test(unquoted(lines[start - 1]!))) {
      start -= 1
    }
    if (start < end) {
      return lines.slice(0, start)
    }
  }
  const bare =
    holder.type === 'list_item_open' ||
    holder.type === 'paragraph_open' ||
    (holder.type === 'heading_open' && holder.markup.startsWith('#'))
  return bare && BARE_MARKER.test(unquoted(lines[end - 1]!)) ? lines.slice(0, end - 1) : lines
}
