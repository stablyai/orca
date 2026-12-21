import type { Token } from '../blocks/mobile-markdown-code-nodes'

/** A line that would start a table row, before a delimiter row makes the block a table. */
const PIPE_ROW = /^ {0,3}\|/
/** A list item's or heading's marker with no word after it yet: `-`, `2.`, `##`, `- [ ]`, `1. **`. */
const BARE_MARKER = /^\s*(?:[-*+]|\d{1,9}[.)]|#{1,6})(?:[ \t]+\[[ xX]?\]?)?[ \t*_`~]*$/

/** The last block's lines without what would draw raw before it forms: a paragraph's trailing
 *  pipe rows, until their delimiter row turns them into a table, and a last line holding only a
 *  marker, until its first word arrives. Growing text only. Code keeps every line, at any depth,
 *  and a finished thematic break (`***`) stays. `tokens` are the block's, its opener first. */
export function withoutFormingTail(lines: string[], tokens: readonly Token[]): string[] {
  const last = tokens[0]
  if (
    last === undefined ||
    last.type === 'hr' ||
    tokens.some((token) => token.type === 'fence' || token.type === 'code_block')
  ) {
    return lines
  }
  let end = lines.length
  while (end > 0 && lines[end - 1]!.trim() === '') {
    end -= 1
  }
  let start = end
  if (last.type === 'paragraph_open') {
    while (start > 0 && PIPE_ROW.test(lines[start - 1]!)) {
      start -= 1
    }
  }
  if (start < end) {
    return lines.slice(0, start)
  }
  return BARE_MARKER.test(lines.at(-1)!) ? lines.slice(0, -1) : lines
}
