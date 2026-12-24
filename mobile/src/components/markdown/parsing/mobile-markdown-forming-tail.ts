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

/** Every formula, code span, authored link and image the parser read, in order. */
function finishedSpans(tokens: readonly Token[]): string[] {
  const spans: string[] = []
  const collect = (token: Token): void => {
    token.children?.forEach(collect)
    if (token.type === 'math_inline' || token.type === 'math_block') {
      spans.push(`math ${token.content}`)
    } else if (token.type === 'code_inline') {
      spans.push(`code ${token.content}`)
    } else if (token.type === 'image' || (token.type === 'link_open' && token.info !== 'auto')) {
      spans.push(`link ${token.attrGet('src') ?? token.attrGet('href')}`)
    }
  }
  tokens.forEach(collect)
  return spans
}

const closerLength = (text: string): number => /[*_~]*$/.exec(text.trimEnd())![0].length

/** Whether the closer added to `text` pairs with nothing, so it would draw. remend skips a closer after
 *  `<b`, so for `**a<b:** and` it adds one more. */
function drawsCloser(text: string, closed: string, tokens: readonly Token[]): boolean {
  if (closerLength(closed) <= closerLength(text)) {
    return false
  }
  const footnotes = tokens.findIndex((token) => token.type === 'footnote_block_open')
  const last = tokens
    .slice(0, footnotes === -1 ? undefined : footnotes)
    .findLast((token) => token.type === 'inline')
    ?.children?.at(-1)
  return last?.type === 'text' && /[*_~]$/.test(last.content)
}

/** An image remend finished: its address is still arriving. */
const HALF_IMAGE = `link ${INCOMPLETE_IMAGE_PLACEHOLDER}`

const isCode = (span: string): boolean => span.startsWith('code ')

/** Whether closing a tail left its finished math, links and images alone. Code closed at the end takes
 *  in what looked like them while its backtick was open. */
function keepsSpans(typed: readonly string[], closed: readonly string[]): boolean {
  const before = typed.filter((span) => !isCode(span))
  const after = closed.filter((span) => !isCode(span))
  const closedCode = closed.length - after.length > typed.length - before.length
  return (
    after.every((span, index) => span === before[index]) &&
    (after.length === before.length || (closedCode && isCode(closed.at(-1)!)))
  )
}

/** Formulas remend could misread: the `[` of `\([0, 1)\)` as a link, the `<b` of `\(a<b\)` as a tag. */
const MISREAD_MATH = /[<[\]~*]/
/** Only markup near the end is still open, so no earlier formula needs hiding. */
const MAX_HIDDEN_MATH = 32
const HIDDEN_MATH = /\uE000(\d+)\uE000/g

/** The block's finished formulas remend could misread. */
function misreadMath(tokens: readonly Token[]): readonly Token[] {
  const math = tokens
    .flatMap((token) => token.children ?? [])
    .filter((child) => child.type === 'math_inline' && MISREAD_MATH.test(child.content))
    .slice(-MAX_HIDDEN_MATH)
  return [...new Map(math.map((token) => [token.markup + token.content, token])).values()]
}

/** `text` with the markup it leaves open closed. `openMath` is the formula still arriving at its end,
 *  which stays as typed; null when nothing can be closed around it. */
function closeMarkup(
  text: string,
  math: readonly Token[],
  openMath: string,
  options: Pick<RemendOptions, 'links' | 'htmlTags' | 'singleTilde' | 'setextHeadings'>
): string | null {
  const typed = openMath ? text.trimEnd() : text
  if (!typed.endsWith(openMath)) {
    return null
  }
  const upToMath = typed.slice(0, typed.length - openMath.length)
  const before = openMath ? upToMath.trimEnd() : upToMath
  // Every copy is hidden, in code too: each comes back as it was.
  const hidden = math.reduce(
    (all, { markup, content }, index) =>
      all.replaceAll(markup + content, () => `${markup}\uE000${index}\uE000`),
    before
  )
  const closed = remend(hidden, {
    linkMode: 'text-only',
    images: options.links,
    katex: false,
    ...options
  }).replace(HIDDEN_MATH, (token, index: string) => math[Number(index)]?.content ?? token)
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
  // Footnotes come after the last block, wherever they were written.
  const footnotes = tokens.findIndex(
    (token, index) => index > lastIndex && token.type === 'footnote_block_open'
  )
  const tailTokens = !last ? [] : tokens.slice(lastIndex, footnotes === -1 ? undefined : footnotes)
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
  const hasMath = chatMath || finishedSpans(tailTokens).some((span) => span.startsWith('math '))
  const spans = hasMath ? finishedSpans(tokens) : []
  let withoutForming: MarkdownRead | null = null
  const math = misreadMath(tailTokens)
  // Where closing links would still change finished math or a finished link beside it, only emphasis
  // and code are closed.
  for (const all of [true, false]) {
    const closed = closeMarkup(trimmed.text, math, openMath, {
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
    if (!hasMath) {
      return result
    }
    const closedSpans = finishedSpans(result.tokens)
    const halfImages = closedSpans.filter((span) => span === HALF_IMAGE).length
    if (
      drawsCloser(trimmed.text, closed, result.tokens) ||
      halfImages !== closed.split(INCOMPLETE_IMAGE_PLACEHOLDER).length - 1
    ) {
      continue
    }
    const finished = closedSpans.filter((span) => span !== HALF_IMAGE)
    if (keepsSpans(spans, finished)) {
      return result
    }
    if (trimmed.text !== tail) {
      withoutForming ??= read(withTail(trimmed.text))
      if (keepsSpans(finishedSpans(withoutForming.tokens), finished)) {
        return result
      }
    }
  }
  return withoutForming ?? source
}
