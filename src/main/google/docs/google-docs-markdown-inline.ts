// Inline Markdown for `orca docs append`: bold, italic, code, links and escapes.

import { decodeMarkdownEntity } from '#shared/text/html-entities'
import { GLOB_DOUBLE_STAR_PATTERN, maskQuotedGlobMarks } from '#shared/markdown/markdown-glob-stars'
import {
  codeSpanEnds,
  IMAGE_DESTINATION,
  matchLinkDestination,
  matchPlainDestination
} from './google-docs-markdown-scan'

export type Span = {
  start: number
  end: number
  bold?: true
  italic?: true
  code?: true
  link?: string
}

// CommonMark's ASCII punctuation: the characters a backslash escapes.
const PUNCTUATION = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/.source
const ESCAPED_PUNCTUATION = new RegExp(String.raw`\\(${PUNCTUATION})`, 'g')
const AMPERSAND_REFERENCE = /&(?:amp|AMP|#0{0,5}38|#[xX]0{0,4}26);/g
// Decode in one pass so an escaped ampersand cannot start a character reference.
const LINK_ESCAPE = new RegExp(`${ESCAPED_PUNCTUATION.source}|${AMPERSAND_REFERENCE.source}`, 'g')
const ENTITY = String.raw`&(?:#[xX][\da-fA-F]{1,6}|#\d{1,7}|[A-Za-z][A-Za-z\d]{0,31});`
const ESCAPE_OR_BACKTICKS = new RegExp(`${ESCAPED_PUNCTUATION.source}|(\`+)|${ENTITY}`, 'g')
const LABEL_CHAR = String.raw`\\.|[^[\]\\]`
// A path such as `app/[[...slug]]/page.tsx` nests two deep.
const LABEL = String.raw`((?:${LABEL_CHAR}|\[(?:${LABEL_CHAR}|\[(?:${LABEL_CHAR})*\](?!\())*\](?!\())+)`
// An image goes in as a link on its alt text; a linked image keeps only its outer link.
const LINK_LABEL = String.raw`\[!\[${LABEL}\]${IMAGE_DESTINATION}\]\(|!?\[${LABEL}\]\(`
// CommonMark flanking: a literal `src/** ` or `f(**kwargs)` must not pair with a later marker.
const SAME_LINE_BOLD = String.raw`(?:(?!\\?(?:\s\*\*\S|[([{]\*\*[\p{L}\p{N}_]))(?:\\[^\n\v]|[^\\\n\v]))+?(?<!\s)`
// Italic may hold whole bold runs: `*italic with **bold** inside*`.
const ITALIC_HELD_BOLD = String.raw`(?!${GLOB_DOUBLE_STAR_PATTERN})\*\*(?![\s*])(?:\\[^\n\v]|[^*\\\n\v])+?(?<!\s)(?!${GLOB_DOUBLE_STAR_PATTERN})\*\*(?!\*)`
const SAME_LINE_ITALIC = String.raw`(?:\\[^\n\v]|[^*\\\s])(?:\\[^\n\v]|[^*\\\n\v]|${ITALIC_HELD_BOLD})*?(?<!\s)(?!(?<=[([{])\*+[\p{L}\p{N}_])`
// Across a wrap the rule is strict; on one line `**Note:**text` still closes.
const WRAPPED_OPENER = String.raw`(?:(?<=(?:^|(?!\*)[\s\p{P}\p{S}])\*{1,3})|(?![\p{P}\p{S}]))`
const WRAPPED_CLOSER = String.raw`(?<!\s)(?!(?<=[\p{P}\p{S}])\*{1,3}[^\s\p{P}\p{S}])`
const WRAPPED_BOLD = String.raw`${WRAPPED_OPENER}(?:(?!\\?(?:\s\*\*\S|(?!\\)[\p{P}\p{S}]\*\*[^\s\p{P}\p{S}]))(?:\\.|[^\\]))+?${WRAPPED_CLOSER}`
const WRAPPED_ITALIC = String.raw`(?<!(?<!\\)\*\*)${WRAPPED_OPENER}(?:\\.|[^*\\\s])(?:\\.|[^*\\])*?${WRAPPED_CLOSER}(?!\*\*)`
// A star in a file pattern (`src/*.ts`) or between two digits (`$100*2`) is text.
const LITERAL_STAR = String.raw`(?<=/)\*(?=/|\.[\w{])|(?<=\d)\*(?=\d)`
const EMPHASIS = String.raw`(?!${GLOB_DOUBLE_STAR_PATTERN})\*\*(?!\s)((?:${SAME_LINE_BOLD}|${WRAPPED_BOLD})(?!${GLOB_DOUBLE_STAR_PATTERN})(?=\*\*))\*\*|(?<![\p{L}\p{M}\p{N}_])__(?!\s)((?:\\.|(?!__)[^\\])+?)(?<!\s)__(?!_*[\p{L}\p{M}\p{N}])|(?!${LITERAL_STAR})(?:(?<!(?<!\\)\*)|(?=\*[\p{L}\p{M}\p{N}]))\*((?:${SAME_LINE_ITALIC}|${WRAPPED_ITALIC})(?!${GLOB_DOUBLE_STAR_PATTERN}|${LITERAL_STAR}))\*|(?<![\p{L}\p{M}\p{N}_])_((?:\\.|[^_\\\s])(?:\\.|[^_\\])*?)(?<!\s)_(?!_*[\p{L}\p{M}\p{N}])`
const LABEL_INLINE = new RegExp(`${ESCAPE_OR_BACKTICKS.source}|${EMPHASIS}`, 'gsu')
// A web address in angle brackets links to itself.
const AUTOLINK = String.raw`<[hH][tT]{2}[pP][sS]?:\/\/[^\s<>]+>`
const INLINE = new RegExp(`${LABEL_INLINE.source}|${LINK_LABEL}|${AUTOLINK}`, 'gsu')
// Why a copy: a shared pattern would lose its place in the caller's loop.
const NESTED_INLINE = new RegExp(LABEL_INLINE)
const MARK_AT = new RegExp(LABEL_INLINE.source, 'gsuy')
// Marks inside a run sit at word edges, so `2*3*4` and `src/*.ts, lib/*.ts` keep their stars.
const OPENS_WORD = /^(?:[\s([{"']|$)/u
const WORD_START = /^\\?[^\s!#$%&)*+,\-./:;<=>?@\\\]^_{|}~]/u
const WORD_END = /[^\s#$%&(*+\-/<=>@[\\^_{|~]$/u
const CLOSES_WORD = /^(?:[\s)\]}"']|[.,;:!?](?:[\s)\]}"']|$)|$)/u
// Why: a run holding a link, a URL or code stays as written; finding those inside a run again went wrong.
const HOLDS_LITERAL = /[[\]<`]|:\/\//

/** Whether a code span that opens in `line[start, end)` is still open at `end`. */
function endsInsideCode(
  line: string,
  start: number,
  end: number,
  codeEnds: Map<number, number>
): boolean {
  let last = start
  for (const { 1: escaped, index } of line.slice(start, end).matchAll(ESCAPE_OR_BACKTICKS)) {
    if (escaped === undefined && start + index >= last) {
      last = codeEnds.get(start + index) ?? last
    }
  }
  return last > end
}

const WORD_CHAR = /[\p{L}\p{N}]/u

/**
 * The end of the italic run opened by the `*` at `open` when it holds bold next to links or code
 * (`*see **this** in [docs](a*b*c)*`), else -1. One forward pass; anything unusual gives up.
 */
function italicPastLinksEnd(line: string, open: number, codeEnds: Map<number, number>): number {
  let inBold = false
  let heldBold = false
  let label = false
  for (let i = open + 1; i < line.length; i += 1) {
    const char = line[i]
    if (char === '\\') {
      i += 1
    } else if (char === '`') {
      const end = codeEnds.get(i)
      if (end === undefined) {
        return -1
      }
      i = end - 1
    } else if (char === '[') {
      if (label) {
        return -1
      }
      label = true
    } else if (char === ']') {
      const link = label && line[i + 1] === '(' ? matchLinkDestination(line, i + 2) : undefined
      if (!link || 'failedRunEnd' in link) {
        return -1
      }
      label = false
      i = link.end - 1
    } else if (char === '*') {
      const stars = line[i + 1] !== '*' ? 1 : line[i + 2] !== '*' ? 2 : 3
      if (label || stars === 3 || (stars === 1 && inBold)) {
        return -1
      }
      if (stars === 1) {
        return heldBold ? i + 1 : -1
      }
      const sitsOnWord = inBold
        ? WORD_CHAR.test(line[i - 1]) && CLOSES_WORD.test(line.slice(i + 2, i + 4))
        : OPENS_WORD.test(line[i - 1]) && WORD_CHAR.test(line[i + 2] ?? '')
      if (!sitsOnWord) {
        return -1
      }
      heldBold ||= inBold
      inBold = !inBold
      i += 1
    } else if (char === '\n' || char === '\v' || char === '<' || char === '_' || char === '~') {
      return -1
    } else if (char === ':' && line.startsWith('//', i + 1)) {
      return -1
    }
  }
  return -1
}

/** Whether the marker at `index` opens an italic run of its own, as it did before bold could hold italic. */
function opensItalic(line: string, index: number): boolean {
  MARK_AT.lastIndex = index
  const match = MARK_AT.exec(line)
  return (match?.[5] ?? match?.[6]) !== undefined
}

/** Removes inline marks and adds their styles at offsets in the resulting text. */
export function inline(
  line: string,
  offset: number,
  spans: Span[],
  marks = INLINE,
  // The style this text already sits in, when it is the inside of a bold or italic run.
  outer?: 'bold' | 'italic',
  // The text on each side of that run.
  around = { before: '', after: '' }
): string {
  const nested = outer !== undefined
  const codeEnds = codeSpanEnds(line)
  let text = ''
  let last = 0
  let failedLinkRunEnd = -1
  const markup = marks === ESCAPE_OR_BACKTICKS ? line : maskQuotedGlobMarks(line)
  marks.lastIndex = 0
  for (let match = marks.exec(markup); match; match = marks.exec(markup)) {
    const [, escaped, ticks, bold1, bold2, italic1, italic2, linkedImage, label] = match
    let [whole] = match
    const linkText = linkedImage ?? label
    const codeEnd = ticks === undefined ? undefined : codeEnds.get(match.index)
    if (ticks !== undefined && codeEnd === undefined) {
      continue
    }
    const marker = (bold1 ?? bold2) === undefined ? 1 : 2
    const isEmphasis = (bold1 ?? bold2 ?? italic1 ?? italic2) !== undefined
    let matchEnd = marks.lastIndex
    // `*italic **bold** text*` was no run before this could hold bold.
    const holdsBold = italic1 !== undefined && /(?<!\\)\*\*/.test(italic1)
    let inner = isEmphasis ? line.slice(match.index + marker, matchEnd - marker) : ''
    const before = match.index === 0 ? around.before : line[match.index - 1]
    const atWordEdges = (run: string, end: number): boolean =>
      OPENS_WORD.test(before) &&
      WORD_START.test(run) &&
      WORD_END.test(run) &&
      CLOSES_WORD.test((line.slice(end, end + 2) + around.after).slice(0, 2))
    if (holdsBold && HOLDS_LITERAL.test(inner)) {
      const end = nested ? -1 : italicPastLinksEnd(markup, match.index, codeEnds)
      if (end === -1) {
        marks.lastIndex = match.index + marker
        continue
      }
      whole = line.slice(match.index, end)
      inner = whole.slice(1, -1)
      matchEnd = end
    }
    // Why: a closing star that used to open a later run keeps doing so.
    if (holdsBold && (!atWordEdges(inner, matchEnd) || opensItalic(markup, matchEnd - 1))) {
      marks.lastIndex = match.index + marker
      continue
    }
    if (
      isEmphasis &&
      codeEnds.size > 0 &&
      endsInsideCode(line, match.index + marker, matchEnd - marker, codeEnds)
    ) {
      marks.lastIndex = match.index + marker
      continue
    }
    // Why: only the other style is new inside a run; `*call __init__ here*` and a URL's `_` stay as written.
    if (
      isEmphasis &&
      nested &&
      ((marker === 2) === (outer === 'bold') ||
        bold2 !== undefined ||
        !atWordEdges(inner, matchEnd))
    ) {
      marks.lastIndex = match.index + marker
      continue
    }
    let link: { url?: string; mail?: string; end: number } | undefined
    if (linkText !== undefined) {
      const destStart = match.index + whole.length
      const matched =
        destStart < failedLinkRunEnd
          ? undefined
          : (matchLinkDestination(line, destStart) ??
            matchPlainDestination(line, match.index, destStart))
      if (!matched || 'failedRunEnd' in matched) {
        if (matched && 'failedRunEnd' in matched && matched.failedRunEnd > failedLinkRunEnd) {
          failedLinkRunEnd = matched.failedRunEnd
        }
        // Resume after `[` so escapes or styles inside a failed label still parse.
        marks.lastIndex = match.index + 1
        continue
      }
      link = matched
    }
    text += line.slice(last, match.index)
    last = codeEnd ?? link?.end ?? match.index + whole.length
    // Resume after a code span or link so nothing inside it is read as a mark.
    marks.lastIndex = last
    if (escaped !== undefined) {
      text += escaped
      continue
    }
    if (whole.startsWith('&')) {
      // Docs drops form feeds and returns, shifting later styles, and reads leading tabs as list levels.
      text += decodeMarkdownEntity(whole).replace(/[\t\f\r]/, ' ')
      continue
    }
    const start = offset + text.length
    if (ticks !== undefined) {
      // Code spans keep backslashes literally; other inline text uses Markdown escapes.
      const code = line.slice(match.index + ticks.length, last - ticks.length).replaceAll('\n', ' ')
      // CommonMark strips one space from each side when both are there, unless it is all spaces.
      const padded = code.startsWith(' ') && code.endsWith(' ') && /[^ ]/.test(code)
      text += padded ? code.slice(1, -1) : code
      spans.push({ start, end: offset + text.length, code: true })
      continue
    }
    if (whole.startsWith('<')) {
      // Backslashes are literal in an autolink; only an ampersand reference is decoded.
      const address = line.slice(match.index + 1, last - 1).replace(AMPERSAND_REFERENCE, '&')
      text += address
      spans.push({ start, end: offset + text.length, link: address })
      continue
    }
    const sides = (end: number) => ({
      before,
      after: (line.slice(end, end + 2) + around.after).slice(0, 2)
    })
    if (link && linkText !== undefined) {
      const from = match.index + (linkedImage ? 3 : whole.startsWith('!') ? 2 : 1)
      const labelText = line.slice(from, from + linkText.length)
      // Why: a mark at a label's edge sits against the text around the link.
      const shown = inline(labelText, start, spans, LABEL_INLINE, undefined, sides(last))
      text += shown
      if (link.url === undefined) {
        const { mail } = link
        const words = shown.toLowerCase().split(/[\s<>(),;:]+/)
        text += mail && !words.includes(mail.toLowerCase()) ? ` (${mail})` : ''
        continue
      }
      const url = link.url.replace(
        LINK_ESCAPE,
        (_, punctuation: string | undefined) => punctuation ?? '&'
      )
      spans.push({ start, end: offset + text.length, link: url })
      continue
    }
    // Bold holds italic and italic holds bold (`***both***`, `**bold with *italic* inside**`).
    const isBold = bold1 !== undefined || bold2 !== undefined
    const style = isBold ? { bold: true as const } : { italic: true as const }
    const plain = !HOLDS_LITERAL.test(inner)
    // Why one level: two styles need no more, and deeper marker runs would rescan the line each time.
    if (nested || (!plain && !holdsBold)) {
      text += inline(inner, start, spans, ESCAPE_OR_BACKTICKS)
      spans.push({ start, end: offset + text.length, ...style })
      continue
    }
    const within = isBold ? 'bold' : 'italic'
    let held: Span[] = []
    let shown: string
    if (holdsBold) {
      // Why: its code, links and `_marks_` were styled before, so they keep their styles.
      shown = inline(inner, start, held, marks)
      marks.lastIndex = last
    } else {
      shown = inline(inner, start, held, NESTED_INLINE, within, sides(last))
    }
    const next = markup[last]
    if (
      isBold &&
      next === whole[0] &&
      markup[last + 1] !== next &&
      !endsInsideCode(line, match.index, last, codeEnds) &&
      !opensItalic(markup, last)
    ) {
      // `**bold *both***` ends on its last two stars; `**bold***italic*` ends on its first two.
      const longerHeld: Span[] = []
      const longer = inline(inner + next, start, longerHeld, NESTED_INLINE, within, sides(last + 1))
      if (longerHeld.some((span) => span.end === start + longer.length)) {
        shown = longer
        held = longerHeld
        last += 1
        marks.lastIndex = last
      }
    }
    text += shown
    spans.push({ start, end: offset + text.length, ...style })
    for (const span of held) {
      spans.push(span)
    }
  }
  return text + line.slice(last)
}
