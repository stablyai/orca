import type { Token } from '../blocks/mobile-markdown-code-nodes'

/** A block's words when it has none yet: nothing, a task box, or emphasis markers still opening. */
const NO_WORDS = /^(?:\[[ xX]?\]?)?[ \t*_`~]*$/

/** An escaped character, an inline code span, or backticks that open none, read in order as
 *  markdown-it does; only a span has the group. */
const BACKTICKS = /\\.|(`+)(?!`).*?[^`]\1(?!`)|`+/gs

/** How many trailing rows of a paragraph start after the last inline code that wraps a line. */
function rowsAfterWrappedCode(content: string): number {
  let after = 0
  for (const match of content.matchAll(BACKTICKS)) {
    if (match[1] && match[0].includes('\n')) {
      after = match.index + match[0].length
    }
  }
  const rows = content.slice(after).split('\n').length
  return after === 0 ? rows : rows - 1
}

/** The last block's lines without what would draw raw before it forms: a paragraph's trailing
 *  pipe rows, until their delimiter row turns them into a table, and a list item or `#` heading
 *  with no word yet. The parser decides: the block holding the last line, and its own content,
 *  free of quote and list markers. Code, a rule (`***`) and a setext heading stay at any depth.
 *  Growing text only. `tokens` are the block's, with maps in the source's lines; `all` is every
 *  source line, and the block starts at `offset`. */
export function withoutFormingTail(
  all: readonly string[],
  tokens: readonly Token[],
  offset: number
): string[] {
  const lines = all.slice(offset)
  // markdown-it reads a lone CR as a line break and split('\n') doesn't, so its maps would be off.
  if (all.some((line) => /\r(?!$)/.test(line))) {
    return lines
  }
  // A line holding only quote markers is the quote's blank line, not where its content ends.
  let end = lines.length
  while (end > 0 && lines[end - 1]!.replace(/^\s*(?:>\s?)*/, '').trim() === '') {
    end -= 1
  }
  const lastLine = offset + end - 1
  // Block openers come before what they hold, so the last one covering the line is the deepest.
  const index = tokens.findLastIndex(
    (token) =>
      token.type !== 'inline' &&
      token.nesting !== -1 &&
      token.map !== null &&
      token.map[0] <= lastLine &&
      lastLine < token.map[1]
  )
  const holder = tokens[index]
  if (!holder || end === 0) {
    return lines
  }
  const inline = tokens[index + 1]?.type === 'inline' ? tokens[index + 1] : undefined
  const content = inline?.content ?? ''
  // Finished inline code is words, even when its text is only `*`.
  const hasCode = inline?.children?.some((child) => child.type === 'code_inline') === true
  if (holder.type === 'paragraph_open') {
    // A paragraph's content has one line per source line, so its trailing rows map back.
    const rows = content.split('\n')
    let pipes = 0
    while (pipes < rows.length && rows[rows.length - 1 - pipes]!.trimStart().startsWith('|')) {
      pipes += 1
    }
    const held = pipes > 0 ? Math.min(pipes, rowsAfterWrappedCode(content)) : 0
    if (held > 0) {
      return lines.slice(0, end - held)
    }
  }
  // A wordless paragraph is a forming item only inside a list; on its own, `[x]` is text.
  const itemParagraph =
    holder.type === 'paragraph_open' && tokens[index - 1]?.type === 'list_item_open'
  const wordless =
    holder.type === 'list_item_open' ||
    ((itemParagraph || (holder.type === 'heading_open' && holder.markup.startsWith('#'))) &&
      !hasCode &&
      NO_WORDS.test(content))
  return wordless ? lines.slice(0, end - 1) : lines
}
