import remend from 'remend'
import type { Token } from '../blocks/mobile-markdown-code-nodes'
import { mathClosed } from '../math/mobile-markdown-math-nodes'

/** A block's words when it has none yet: nothing, a task box, or emphasis markers still opening. */
const NO_WORDS = /^(?:\[[ xX]?\]?)?[ \t*_`~]*$/

/** An escaped character, an inline code span, or backticks that open none, read in order as
 *  markdown-it does; only a span has the group. */
const BACKTICKS = /\\.|(`+)(?!`).*?[^`]\1(?!`)|`+/gs

const LONE_CR = /\r(?!$)/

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

/** The last block's text without what would draw raw before it forms: a paragraph's trailing
 *  pipe rows, until their delimiter row turns them into a table, and a list item or `#` heading
 *  with no word yet. The parser decides: the block holding the last line, and its own content,
 *  free of quote and list markers. Code, a rule (`***`) and a setext heading stay at any depth.
 *  Growing text only. `tokens` are the block's, with maps in the source's lines; `all` is every
 *  source line, `offset` is where the block starts, and `tail` is its untrimmed text. */
function withoutFormingTail(
  all: readonly string[],
  tokens: readonly Token[],
  offset: number,
  tail: string
): string {
  const length = all.length - offset
  // A line holding only quote markers is the quote's blank line, not where its content ends.
  let end = length
  while (end > 0 && all[offset + end - 1]!.replace(/^\s*(?:>\s?)*/, '').trim() === '') {
    end -= 1
  }
  if (end <= 0) {
    return tail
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
  if (!holder) {
    return tail
  }
  const isParagraph = holder.type === 'paragraph_open'
  const isHeading = holder.type === 'heading_open' && holder.markup.startsWith('#')
  if (!isParagraph && !isHeading && holder.type !== 'list_item_open') {
    return tail
  }
  let kept = length
  const inline = tokens[index + 1]?.type === 'inline' ? tokens[index + 1] : undefined
  const content = inline?.content ?? ''
  if (isParagraph) {
    // A paragraph's content has one line per source line, so its trailing rows map back.
    const rows = content.split('\n')
    let pipes = 0
    while (pipes < rows.length && rows[rows.length - 1 - pipes]!.trimStart().startsWith('|')) {
      pipes += 1
    }
    const held = pipes > 0 ? Math.min(pipes, rowsAfterWrappedCode(content)) : 0
    if (held > 0) {
      kept = end - held
    }
  }
  if (kept === length) {
    // A wordless paragraph is a forming item only inside a list; on its own, `[x]` is text.
    const itemParagraph = isParagraph && tokens[index - 1]?.type === 'list_item_open'
    // Finished inline code is words, even when its text is only `*`.
    const wordless =
      holder.type === 'list_item_open' ||
      ((itemParagraph || isHeading) &&
        inline?.children?.some((child) => child.type === 'code_inline') !== true &&
        NO_WORDS.test(content))
    if (wordless) {
      kept = end - 1
    }
  }
  // markdown-it reads a lone CR as a line break and split('\n') doesn't, so its maps would be off.
  if (kept === length || all.some((line) => line.includes('\r') && LONE_CR.test(line))) {
    return tail
  }
  return all.slice(offset, offset + Math.max(0, kept)).join('\n')
}

/** The text with the markup its last top-level block leaves open closed, as desktop closes it,
 *  and without a table or list item still forming there. Only that block: a lone `*` earlier in
 *  the reply is no opener, and remend would close it. */
export function withLastBlockClosed(
  source: string,
  tokens: readonly Token[],
  chatMath: boolean
): string {
  const lastIndex = tokens.findLastIndex((token) => token.level === 0 && token.map)
  const last = lastIndex !== -1 ? tokens[lastIndex] : undefined
  // A top-level code block needs neither forming-tail trimming nor remend's inline closing.
  if (
    last &&
    lastIndex === tokens.length - 1 &&
    (last.type === 'fence' || last.type === 'code_block')
  ) {
    return source
  }
  const lastBlock = last?.map?.[0] ?? 0
  const lines = source.split('\n')
  const tail = lastBlock === 0 ? source : lines.slice(lastBlock).join('\n')
  // Like desktop, unfinished math stays as typed: remend would rewrite TeX as Markdown.
  const tailTokens = !last ? [] : lastIndex === 0 ? tokens : tokens.slice(lastIndex)
  if (tailTokens.some((token) => !mathClosed(token)) || (chatMath && /\\[[(]/.test(tail))) {
    return source
  }
  const closed = remend(withoutFormingTail(lines, tailTokens, lastBlock, tail), {
    linkMode: 'text-only',
    katex: false
  })
  if (closed === tail) {
    return source
  }
  return lastBlock === 0 ? closed : [...lines.slice(0, lastBlock), closed].join('\n')
}
