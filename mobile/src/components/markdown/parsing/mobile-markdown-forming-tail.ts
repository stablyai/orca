import remend from 'remend'
import { replaceInlineCodeSpans } from '../../../../../src/shared/markdown/markdown-inline-code-spans'
import type { Token } from '../blocks/mobile-markdown-code-nodes'
import { mathClosed } from '../math/mobile-markdown-math-nodes'
import { formingTableRows } from './mobile-markdown-forming-table'

/** A block's words when it has none yet: nothing, a task box, or emphasis markers still opening. */
const NO_WORDS = /^(?:\[[ xX]?\]?)?[ \t*_`~]*$/

const LONE_CR = /\r(?!$)/

/** A line containing only spaces, tabs, or blockquote markers (linear-time, no backtracking). */
const QUOTE_OR_BLANK = /^[ \t>]*\r?$/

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
  tail: string,
  hasBlockTableAt: (source: string, line: number) => boolean
): { text: string; inTable: boolean } {
  const length = all.length - offset
  const isCodeLine = (line: number): boolean =>
    tokens.some(
      (token) =>
        (token.type === 'fence' || token.type === 'code_block') &&
        token.map !== null &&
        token.map[0] <= line &&
        line < token.map[1]
    )
  // A line holding only quote markers is the quote's blank line, not where its content ends.
  let end = length
  while (end > 0 && QUOTE_OR_BLANK.test(all[offset + end - 1]!) && !isCodeLine(offset + end - 1)) {
    end -= 1
  }
  if (end <= 0) {
    return { text: tail, inTable: false }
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
    return { text: tail, inTable: false }
  }
  const inTable = tokens.some(
    (token) =>
      token.type === 'table_open' &&
      token.map !== null &&
      token.map[0] <= lastLine &&
      lastLine < token.map[1]
  )
  const isParagraph = holder.type === 'paragraph_open'
  const isAtxHeading = holder.type === 'heading_open' && holder.markup.startsWith('#')
  const isSetextDash = holder.type === 'heading_open' && holder.markup === '-'
  if (!isParagraph && !isAtxHeading && !isSetextDash && holder.type !== 'list_item_open') {
    return { text: tail, inTable }
  }
  let kept = length
  const inline = tokens[index + 1]?.type === 'inline' ? tokens[index + 1] : undefined
  const content = inline?.content ?? ''
  if (isParagraph || isSetextDash) {
    // A trailing `\r` at EOF is already a line break to markdown-it's normalizer even before `\n` arrives.
    const trailingCrBreak = end === length && all[lastLine]!.endsWith('\r') ? 1 : 0
    const held = formingTableRows(
      all,
      offset,
      lastLine,
      holder,
      content,
      length - end + trailingCrBreak,
      /[ \t]\r?$/.test(all[lastLine]!),
      hasBlockTableAt
    )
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
      ((itemParagraph || isAtxHeading) &&
        inline?.children?.some((child) => child.type === 'code_inline') !== true &&
        NO_WORDS.test(content))
    if (wordless) {
      kept = end - 1
    }
  }
  // markdown-it reads a lone CR as a line break and split('\n') doesn't, so its maps would be off.
  if (kept === length || all.some((line) => line.includes('\r') && LONE_CR.test(line))) {
    return { text: tail, inTable }
  }
  return { text: all.slice(offset, offset + Math.max(0, kept)).join('\n'), inTable: false }
}

/** Whether `text` still has a chat-math opener outside inline code. `\(` cannot cross a line. */
function hasUnclosedChatMath(text: string): boolean {
  const prose = replaceInlineCodeSpans(text, () => ' ')
  for (let index = 0; index < prose.length; index += 1) {
    if (prose[index] !== '\\') {
      continue
    }
    const open = prose[index + 1]
    if (open !== '(' && open !== '[') {
      continue
    }
    const close = open === '(' ? ')' : ']'
    let at = index + 2
    let found = false
    while (at < prose.length) {
      if (open === '(' && prose[at] === '\n') {
        break
      }
      if (prose[at] === '\\' && prose[at + 1] === close) {
        found = true
        at += 2
        break
      }
      at += 1
    }
    if (!found) {
      return true
    }
    index = at - 1
  }
  return false
}

/** The text with the markup its last top-level block leaves open closed, as desktop closes it,
 *  and without a table or list item still forming there. Only that block: a lone `*` earlier in
 *  the reply is no opener, and remend would close it. */
export function withLastBlockClosed(
  source: string,
  tokens: readonly Token[],
  chatMath: boolean,
  hasBlockTableAt: (source: string, line: number) => boolean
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
  // Unfinished math stays as typed: remend drops `[` from an open `\[` and escapes `~` inside an open `\(`.
  // A finished formula, or the same characters inside code, must not block emphasis after them.
  const tailTokens = !last ? [] : lastIndex === 0 ? tokens : tokens.slice(lastIndex)
  if (tailTokens.some((token) => !mathClosed(token)) || (chatMath && hasUnclosedChatMath(tail))) {
    return source
  }
  const trimmed = withoutFormingTail(lines, tailTokens, lastBlock, tail, hasBlockTableAt)
  const closed = remend(trimmed.text, {
    linkMode: 'text-only',
    katex: false,
    // A table's delimiter row (`--`) or body cell is never a setext heading; remend's `\u200b` would break it.
    setextHeadings: !trimmed.inTable
  })
  if (closed === tail) {
    return source
  }
  return lastBlock === 0 ? closed : [...lines.slice(0, lastBlock), closed].join('\n')
}
