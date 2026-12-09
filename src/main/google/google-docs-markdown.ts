// Markdown to Docs edits, for `orca docs append` (the Docs API takes no Markdown): headings, bullet
// and numbered lists, bold, italic, code and links. Tables and quotes go in as plain lines.

import { markdownHardBreaks } from './google-docs-hard-breaks'

type Span = { start: number; end: number; bold?: true; italic?: true; code?: true; link?: string }
type Paragraph = { start: number; end: number; heading?: number; list?: 'bullet' | 'numbered' }

export type MarkdownText = { text: string; paragraphs: Paragraph[]; spans: Span[] }

// CommonMark's ASCII punctuation: the characters a backslash escapes.
const PUNCTUATION = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/.source
const ESCAPED_PUNCTUATION = new RegExp(String.raw`\\(${PUNCTUATION})`, 'g')
const ESCAPE_OR_BACKTICKS = new RegExp(`${ESCAPED_PUNCTUATION.source}|(\`+)`, 'g')
const LINK_SCHEME = /https?\\?:\\?\/\\?\//y
const LINK_TITLE = /\s+"[^"]*"\)/y
const WHITESPACE = /\s/
const STYLED =
  /\*\*((?:\\.|[^\\])+?)\*\*|(?<![\p{L}\p{M}\p{N}_])__((?:\\.|(?!__)[^\\])+?)__(?!_*[\p{L}\p{M}\p{N}])|\[((?:\\.|[^[\]\\])+)\]\(|\*((?:\\.|[^*\\\s])(?:\\.|[^*\\])*?)\*|(?<![\p{L}\p{M}\p{N}_])_((?:\\.|[^_\\\s])(?:\\.|[^_\\])*?)_(?!_*[\p{L}\p{M}\p{N}])/u
    .source
const INLINE = new RegExp(`${ESCAPE_OR_BACKTICKS.source}|${STYLED}`, 'gu')

type LinkMatch = { url: string; end: number } | { failedRunEnd: number }

/** Parses an HTTP(S) link destination after `](` in one pass so unclosed runs stay linear. */
function matchLinkDestination(line: string, destStart: number): LinkMatch | undefined {
  LINK_SCHEME.lastIndex = destStart
  if (!LINK_SCHEME.test(line)) {
    return undefined
  }
  const bodyStart = LINK_SCHEME.lastIndex
  let i = bodyStart
  let depth = 0
  let balanced = true
  let firstClose = -1
  let trailingBackslash = false

  while (i < line.length && !WHITESPACE.test(line[i]!)) {
    const ch = line[i]
    if (ch === '\\') {
      if (i + 1 < line.length && !WHITESPACE.test(line[i + 1]!)) {
        i += 2
        continue
      }
      trailingBackslash = true
      break
    }
    if (ch === '(') {
      if (balanced && depth === 0) {
        depth = 1
      } else {
        balanced = false
        if (firstClose !== -1) {
          return { url: line.slice(destStart, firstClose), end: firstClose + 1 }
        }
      }
      i += 1
      continue
    }
    if (ch === ')') {
      if (i === bodyStart) {
        return undefined
      }
      if (!balanced || depth === 0) {
        return { url: line.slice(destStart, i), end: i + 1 }
      }
      depth = 0
      if (firstClose === -1) {
        firstClose = i
      }
      i += 1
      continue
    }
    i += 1
  }

  if (i === bodyStart) {
    return undefined
  }
  if (!trailingBackslash && i < line.length && ((balanced && depth === 0) || firstClose === -1)) {
    LINK_TITLE.lastIndex = i
    if (LINK_TITLE.test(line)) {
      return { url: line.slice(destStart, i), end: LINK_TITLE.lastIndex }
    }
  }
  if (firstClose !== -1) {
    return { url: line.slice(destStart, firstClose), end: firstClose + 1 }
  }
  return { failedRunEnd: trailingBackslash ? i + 1 : i }
}

/** Maps each backtick run's start to its code span's end: the next run of the same length. */
function codeSpanEnds(text: string): Map<number, number> {
  // Indexed up front so a run with no closer costs one step, not a rescan.
  const ends = new Map<number, number>()
  const nextRunByLength = new Map<number, number>()
  for (const run of [...text.matchAll(/`+/g)].toReversed()) {
    const length = run[0].length
    const next = nextRunByLength.get(length)
    if (next !== undefined) {
      ends.set(run.index, next + length)
    }
    // Why: an escaped first backtick leaves the rest of the run to open a shorter span one index later.
    const shorter = nextRunByLength.get(length - 1)
    if (shorter !== undefined) {
      ends.set(run.index + 1, shorter + length - 1)
    }
    nextRunByLength.set(length, run.index)
  }
  return ends
}

/** Decodes escapes in styled text, leaving code spans inside it as written. */
function decodeInlineText(inner: string): string {
  const codeEnds = codeSpanEnds(inner)
  let text = ''
  let last = 0
  for (const { 0: whole, 1: escaped, index } of inner.matchAll(ESCAPE_OR_BACKTICKS)) {
    if (index < last) {
      continue
    }
    const end = escaped === undefined ? codeEnds.get(index) : index + whole.length
    if (end === undefined) {
      continue
    }
    text += inner.slice(last, index) + (escaped ?? inner.slice(index, end))
    last = end
  }
  return text + inner.slice(last)
}

/** One line's inline marks: the text without them, and where each style goes. */
function inline(line: string, offset: number): { text: string; spans: Span[] } {
  const codeEnds = codeSpanEnds(line)
  let text = ''
  const spans: Span[] = []
  let last = 0
  let failedLinkRunEnd = -1
  INLINE.lastIndex = 0
  for (let match = INLINE.exec(line); match; match = INLINE.exec(line)) {
    const [whole, escaped, ticks, bold1, bold2, linkText, italic1, italic2] = match
    const codeEnd = ticks === undefined ? undefined : codeEnds.get(match.index)
    if (ticks !== undefined && codeEnd === undefined) {
      continue
    }
    let link: { url: string; end: number } | undefined
    if (linkText !== undefined) {
      const destStart = match.index + whole.length
      const matched =
        destStart < failedLinkRunEnd ? undefined : matchLinkDestination(line, destStart)
      if (!matched || 'failedRunEnd' in matched) {
        if (matched && 'failedRunEnd' in matched && matched.failedRunEnd > failedLinkRunEnd) {
          failedLinkRunEnd = matched.failedRunEnd
        }
        // Resume after `[` so escapes or styles inside a failed label still parse.
        INLINE.lastIndex = match.index + 1
        continue
      }
      link = matched
    }
    text += line.slice(last, match.index)
    last = codeEnd ?? link?.end ?? match.index + whole.length
    // Resume after a code span or link so nothing inside it is read as a mark.
    INLINE.lastIndex = last
    if (escaped !== undefined) {
      text += escaped
      continue
    }
    const start = offset + text.length
    if (ticks !== undefined) {
      // Code spans keep backslashes literally; other inline text uses Markdown escapes.
      const code = line.slice(match.index + ticks.length, last - ticks.length)
      // CommonMark strips one space from each side when both are there, unless it is all spaces.
      const padded = code.startsWith(' ') && code.endsWith(' ') && /[^ ]/.test(code)
      text += padded ? code.slice(1, -1) : code
      spans.push({ start, end: offset + text.length, code: true })
      continue
    }
    text += decodeInlineText(bold1 ?? bold2 ?? linkText ?? italic1 ?? italic2 ?? '')
    const end = offset + text.length
    spans.push(
      bold1 !== undefined || bold2 !== undefined
        ? { start, end, bold: true }
        : link !== undefined
          ? { start, end, link: link.url.replace(ESCAPED_PUNCTUATION, '$1') }
          : { start, end, italic: true }
    )
  }
  return { text: text + line.slice(last), spans }
}

export function markdownToDocText(markdown: string): MarkdownText {
  const source = markdown.replace(/\r\n?/g, '\n')
  const lines = source.split('\n')
  const hardBreaks = markdownHardBreaks(source)
  const paragraphs: Paragraph[] = []
  const spans: Span[] = []
  const out: string[] = []
  let length = 0
  let inCode = false
  // A soft-wrapped line continues the paragraph above it.
  let open = false
  let hardBreak: 'spaces' | 'backslash' | undefined
  const push = (line: string, style: Omit<Paragraph, 'start' | 'end'> = {}, raw = false) => {
    const start = length + (out.length ? 1 : 0)
    const shown = raw ? { text: line, spans: [] } : inline(line, start)
    out.push(shown.text)
    length = start + shown.text.length
    paragraphs.push({ start, end: length, ...style })
    spans.push(...shown.spans)
    if (raw) {
      spans.push({ start, end: length, code: true })
    }
  }
  for (const [index, line] of lines.entries()) {
    if (/^\s*```/.test(line)) {
      inCode = !inCode
      open = false
      continue
    }
    if (inCode) {
      push(line, {}, true)
      continue
    }
    const trimmed = line.trim()
    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed)
    const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line)
    if (
      !trimmed ||
      /^([-*_])[ \t]*(?:\1[ \t]*){2,}$/.test(trimmed) ||
      /^[\s:|-][\s:-]*\|[\s:|-]*$/.test(trimmed)
    ) {
      open = false
    } else if (heading) {
      push(heading[2] ?? '', { heading: heading[1]?.length ?? 1 })
      open = false
    } else if (item) {
      // Nesting goes in as leading tabs, which Docs turns into list levels.
      const level = Math.floor((item[1] ?? '').replace(/\t/g, '  ').length / 2)
      push(`${'\t'.repeat(level)}${item[3] ?? ''}`, {
        list: /\d/.test(item[2] ?? '') ? 'numbered' : 'bullet'
      })
      open = false
    } else if (open && !trimmed.startsWith('|')) {
      if (hardBreak === 'backslash') {
        out[out.length - 1] = out.at(-1)!.slice(0, -1)
        length -= 1
      }
      // A vertical tab is Docs' line break inside the same paragraph.
      const joined = inline(`${hardBreak ? '\v' : ' '}${trimmed.replace(/^>\s?/, '')}`, length)
      out[out.length - 1] += joined.text
      length += joined.text.length
      paragraphs.at(-1)!.end = length
      spans.push(...joined.spans)
    } else {
      push(trimmed.replace(/^>\s?/, ''))
      open = !trimmed.startsWith('|')
    }
    hardBreak = hardBreaks.get(index + 1)
  }
  return { text: out.join('\n'), paragraphs, spans }
}

/** The batchUpdate requests that insert `markdown` at `index`, styled, after an optional new line. */
export function appendRequests(markdown: string, index: number, newParagraph: boolean): unknown[] {
  const converted = markdownToDocText(markdown)
  const base = index + (newParagraph ? 1 : 0)
  const all = { startIndex: base, endIndex: base + converted.text.length }
  const range = (part: { start: number; end: number }) => ({
    startIndex: base + part.start,
    endIndex: base + Math.max(part.end, part.start + 1)
  })
  // Inserted text takes the style around it; clear that first, then apply the Markdown's own.
  const requests: unknown[] = [
    { insertText: { location: { index }, text: `${newParagraph ? '\n' : ''}${converted.text}` } },
    {
      updateParagraphStyle: {
        range: all,
        paragraphStyle: { namedStyleType: 'NORMAL_TEXT' },
        fields: 'namedStyleType'
      }
    },
    { deleteParagraphBullets: { range: all } },
    {
      updateTextStyle: { range: all, textStyle: {}, fields: 'bold,italic,link,weightedFontFamily' }
    }
  ]
  for (const paragraph of converted.paragraphs.filter((entry) => entry.heading)) {
    requests.push({
      updateParagraphStyle: {
        range: range(paragraph),
        paragraphStyle: { namedStyleType: `HEADING_${paragraph.heading}` },
        fields: 'namedStyleType'
      }
    })
  }
  for (const span of converted.spans.filter((entry) => entry.end > entry.start)) {
    const style = span.bold
      ? { textStyle: { bold: true }, fields: 'bold' }
      : span.italic
        ? { textStyle: { italic: true }, fields: 'italic' }
        : span.link
          ? { textStyle: { link: { url: span.link } }, fields: 'link' }
          : {
              textStyle: { weightedFontFamily: { fontFamily: 'Roboto Mono' } },
              fields: 'weightedFontFamily'
            }
    requests.push({ updateTextStyle: { range: range(span), ...style } })
  }
  // Runs of list items become one list each; last first, since each removes its leading tabs.
  const lists: { start: number; end: number; list: 'bullet' | 'numbered' }[] = []
  for (const paragraph of converted.paragraphs) {
    const previous = lists.at(-1)
    if (!paragraph.list) {
      continue
    }
    if (previous && previous.list === paragraph.list && previous.end + 1 === paragraph.start) {
      previous.end = paragraph.end
    } else {
      lists.push({ start: paragraph.start, end: paragraph.end, list: paragraph.list })
    }
  }
  for (const list of lists.toReversed()) {
    requests.push({
      createParagraphBullets: {
        range: range(list),
        bulletPreset:
          list.list === 'numbered' ? 'NUMBERED_DECIMAL_ALPHA_ROMAN' : 'BULLET_DISC_CIRCLE_SQUARE'
      }
    })
  }
  return requests
}
