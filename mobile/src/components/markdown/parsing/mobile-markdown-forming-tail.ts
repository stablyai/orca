import remend, { INCOMPLETE_IMAGE_PLACEHOLDER, type RemendOptions } from 'remend'
import type { Token } from '../blocks/mobile-markdown-code-nodes'
import type { MathEnv } from '../math/mobile-markdown-math'
import { mathClosed, UNCLOSED_MATH } from '../math/mobile-markdown-math-nodes'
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

/** One parse: the text, its tokens, and the env the parse filled. */
export type MarkdownRead = { text: string; tokens: readonly Token[]; env: MathEnv }

/** Every formula, authored link and image the parser read, in order: closing what is still open must
 *  leave these alone. */
function finishedSpans(tokens: readonly Token[]): string[] {
  const spans: string[] = []
  const collect = (token: Token): void => {
    token.children?.forEach(collect)
    if (token.type === 'math_inline' || token.type === 'math_block') {
      spans.push(`math ${token.content}`)
    } else if (token.type === 'image' || (token.type === 'link_open' && token.info !== 'auto')) {
      spans.push(`link ${token.attrGet('src') ?? token.attrGet('href')}`)
    }
  }
  tokens.forEach(collect)
  return spans
}

/** `text` with the markup it leaves open closed. `openMath` is the formula still arriving at its end,
 *  which stays as typed; null when nothing can be closed around it. */
function closeMarkup(
  text: string,
  openMath: string,
  options: Pick<RemendOptions, 'links' | 'htmlTags' | 'singleTilde' | 'setextHeadings'>
): string | null {
  const typed = openMath ? text.trimEnd() : text
  if (!typed.endsWith(openMath)) {
    return null
  }
  const upToMath = typed.slice(0, typed.length - openMath.length)
  const before = openMath ? upToMath.trimEnd() : upToMath
  const closed = remend(before, {
    linkMode: 'text-only',
    images: options.links,
    katex: false,
    ...options
  })
  if (!openMath) {
    return closed
  }
  // A closer the formula's text already holds pairs up there.
  const closers = closed.slice(before.length)
  return closed.startsWith(before) && !openMath.includes(closers || openMath)
    ? closed + text.slice(before.length)
    : null
}

/** The text with the markup its last top-level block leaves open closed, as desktop closes it,
 *  and without a table or list item still forming there. Only that block: a lone `*` earlier in
 *  the reply is no opener, and remend would close it. */
export function withLastBlockClosed(
  source: MarkdownRead,
  hasBlockTableAt: (source: string, line: number) => boolean,
  read: (text: string) => MarkdownRead
): MarkdownRead {
  const { tokens } = source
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
  const lines = source.text.split('\n')
  const tail = lastBlock === 0 ? source.text : lines.slice(lastBlock).join('\n')
  const withTail = (text: string): string =>
    lastBlock === 0 ? text : [...lines.slice(0, lastBlock), text].join('\n')
  const tailTokens = !last ? [] : lastIndex === 0 ? tokens : tokens.slice(lastIndex)
  const chatMath = source.env.chatMath && /\\[[(]/.test(tail)
  let openMath = ''
  for (const token of tailTokens) {
    const unclosed = token.children?.find((child) => child.type === UNCLOSED_MATH)
    // Like desktop, a display block, table row or HTML with unfinished math stays as typed.
    if (
      !mathClosed(token) ||
      (unclosed && token.map === null) ||
      (chatMath && token.type === 'html_block')
    ) {
      return source
    }
    openMath = unclosed?.content ?? openMath
  }
  const trimmed = withoutFormingTail(lines, tailTokens, lastBlock, tail, hasBlockTableAt)
  let typed = source
  let spans = finishedSpans(tokens)
  if (trimmed.text !== tail && spans.length > 0) {
    typed = read(withTail(trimmed.text))
    spans = finishedSpans(typed.tokens)
  }
  // remend takes the `[` of `\([0, 1)\)` for a half-written link and escapes a `~` there. Where that
  // changes finished math or a finished link, only emphasis and code are closed.
  for (const all of [true, false]) {
    const closed = closeMarkup(trimmed.text, openMath, {
      links: all && !openMath,
      singleTilde: all,
      // Beside math, `a<b` is more often an inequality than a half-written tag, which remend cuts.
      htmlTags: all && !chatMath,
      // A table's delimiter row (`--`) or body cell is never a setext heading; remend's `\u200b` would break it.
      setextHeadings: !trimmed.inTable && !openMath
    })
    if (closed === null) {
      continue
    }
    if (closed === tail) {
      return source
    }
    const result = read(withTail(closed))
    const expected = closed.includes(INCOMPLETE_IMAGE_PLACEHOLDER)
      ? [...spans, `link ${INCOMPLETE_IMAGE_PLACEHOLDER}`]
      : spans
    const kept = finishedSpans(result.tokens)
    if (kept.length === expected.length && kept.every((span, index) => span === expected[index])) {
      return result
    }
  }
  return typed
}
