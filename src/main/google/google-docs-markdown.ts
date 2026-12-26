// Markdown to Docs edits, for `orca docs append` (the Docs API takes no Markdown): headings, bullet
// and numbered lists, bold, italic, code and links. Tables and quotes go in as plain lines.

import { createMarkdownFenceTracker } from '../../shared/markdown/markdown-fence-scanner'
import { GLOB_DOUBLE_STAR_PATTERN } from '../../shared/markdown/markdown-glob-stars'
import { codeSpanEnds, matchLinkDestination } from './google-docs-markdown-scan'
import { markdownHardBreaks } from './google-docs-hard-breaks'

type Span = { start: number; end: number; bold?: true; italic?: true; code?: true; link?: string }
type Paragraph = { start: number; end: number; heading?: number; list?: 'bullet' | 'numbered' }

export type MarkdownText = { text: string; paragraphs: Paragraph[]; spans: Span[] }

// CommonMark's ASCII punctuation: the characters a backslash escapes.
const PUNCTUATION = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/.source
const ESCAPED_PUNCTUATION = new RegExp(String.raw`\\(${PUNCTUATION})`, 'g')
const ESCAPE_OR_BACKTICKS = new RegExp(`${ESCAPED_PUNCTUATION.source}|(\`+)`, 'g')
const LINK_LABEL = String.raw`\[((?:\\.|[^[\]\\])+)\]\(`
const emphasisPattern = ({
  opener = '',
  closer = '',
  boldStop = ''
}: { opener?: string; closer?: string; boldStop?: string } = {}) =>
  String.raw`(?!${GLOB_DOUBLE_STAR_PATTERN})\*\*${opener}((?:${boldStop}(?:\\.|[^\\]))+?)${closer}(?!${GLOB_DOUBLE_STAR_PATTERN})\*\*|(?<![\p{L}\p{M}\p{N}_])__${opener}((?:\\.|(?!__)[^\\])+?)${closer}__(?!_*[\p{L}\p{M}\p{N}])|(?:(?<!(?<!\\)\*)|(?=\*[\p{L}\p{M}\p{N}]))\*((?:\\.|[^*\\\s])(?:\\.|[^*\\])*?)(?<!\s)(?!${GLOB_DOUBLE_STAR_PATTERN})\*|(?<![\p{L}\p{M}\p{N}_])_((?:\\.|[^_\\\s])(?:\\.|[^_\\])*?)${closer}_(?!_*[\p{L}\p{M}\p{N}])`
const INLINE = new RegExp(`${ESCAPE_OR_BACKTICKS.source}|${emphasisPattern()}`, 'gu')
const LINKS = new RegExp(`${ESCAPE_OR_BACKTICKS.source}|${LINK_LABEL}`, 'gu')
const LABEL_INLINE = new RegExp(
  `${ESCAPE_OR_BACKTICKS.source}|${emphasisPattern({
    opener: String.raw`(?!\s)`,
    closer: String.raw`(?<!\s)`,
    boldStop: String.raw`(?!\\?\s\*\*\S)`
  })}`,
  'gu'
)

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

type Link = { start: number; end: number; label: string; url: string }

// Keep offsets intact while hiding delimiters inside links from the outer emphasis scan.
function scanLinks(line: string, codeEnds: Map<number, number>) {
  const links: Link[] = []
  let masked = ''
  let last = 0
  let failedLinkRunEnd = -1
  LINKS.lastIndex = 0
  for (let match = LINKS.exec(line); match; match = LINKS.exec(line)) {
    const [, , , label] = match
    if (label === undefined) {
      // Escaped punctuation and code spans can contain literal link syntax.
      LINKS.lastIndex = codeEnds.get(match.index) ?? LINKS.lastIndex
      continue
    }
    const destStart = LINKS.lastIndex
    const link = destStart < failedLinkRunEnd ? undefined : matchLinkDestination(line, destStart)
    if (!link || 'failedRunEnd' in link) {
      failedLinkRunEnd = link?.failedRunEnd ?? failedLinkRunEnd
      LINKS.lastIndex = match.index + 1
      continue
    }
    links.push({ start: match.index, label, ...link })
    masked += line.slice(last, match.index) + '.'.repeat(link.end - match.index)
    last = LINKS.lastIndex = link.end
  }
  return { masked: masked + line.slice(last), links }
}

/** One line's inline marks: the text without them, and where each style goes. */
function inline(line: string, offset: number, marks = INLINE): { text: string; spans: Span[] } {
  const codeEnds = codeSpanEnds(line)
  const { masked, links } =
    marks === INLINE && line.includes('](')
      ? scanLinks(line, codeEnds)
      : { masked: line, links: [] }
  let text = ''
  const spans: Span[] = []
  let nextLink = 0
  const append = (from: number, to: number, decode = (value: string) => value) => {
    while (nextLink < links.length && links[nextLink].start < to) {
      const link = links[nextLink++]
      // Overlapping code and emphasis can leave a pre-scanned link inside already emitted code.
      if (link.start < from) {
        continue
      }
      text += decode(line.slice(from, link.start))
      const start = offset + text.length
      const label = inline(link.label, start, LABEL_INLINE)
      text += label.text
      const url = link.url.replace(ESCAPED_PUNCTUATION, '$1')
      spans.push(...label.spans, { start, end: offset + text.length, link: url })
      from = link.end
    }
    text += decode(line.slice(from, to))
  }
  let last = 0
  marks.lastIndex = 0
  for (let match = marks.exec(masked); match; match = marks.exec(masked)) {
    const [whole, escaped, ticks, bold1, bold2] = match
    const codeEnd = ticks === undefined ? undefined : codeEnds.get(match.index)
    if (ticks !== undefined && codeEnd === undefined) {
      continue
    }
    append(last, match.index)
    last = codeEnd ?? match.index + whole.length
    marks.lastIndex = last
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
    const bold = bold1 !== undefined || bold2 !== undefined
    const width = bold ? 2 : 1
    append(match.index + width, last - width, decodeInlineText)
    const end = offset + text.length
    spans.push(bold ? { start, end, bold: true } : { start, end, italic: true })
  }
  append(last, line.length)
  return { text, spans }
}

/** Where a line's indentation ends, up to `limit` columns, with tabs at stops of four. */
function indentation(line: string, limit = Infinity): { at: number; column: number } {
  let at = 0
  let column = 0
  for (; column < limit && (line[at] === ' ' || line[at] === '\t'); at += 1) {
    column = line[at] === '\t' ? column + 4 - (column % 4) : column + 1
  }
  return { at, column }
}

export async function markdownToDocText(markdown: string): Promise<MarkdownText> {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const hardBreaks = await markdownHardBreaks(lines)
  const paragraphs: Paragraph[] = []
  const spans: Span[] = []
  const out: string[] = []
  let length = 0
  const fence = createMarkdownFenceTracker()
  // A fence nested in a list item is indented; its code lines drop that many columns.
  let fenceIndent = 0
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
    const trimmed = line.trim()
    const inCode = fence.insideFence
    if (!inCode || /^\s*(?:`{3,}|~{3,})[ \t]*$/.test(line)) {
      // Docs accepts backticks at any indentation. Tildes follow the shared scanner.
      fence.consume(trimmed.startsWith('```') ? trimmed : line.trimEnd())
    }
    if (inCode !== fence.insideFence) {
      fenceIndent = indentation(line).column
      open = false
      continue
    }
    if (inCode) {
      const { at, column } = indentation(line, fenceIndent)
      // A tab that crosses the fence's column keeps the rest of its width as spaces.
      push(' '.repeat(Math.max(0, column - fenceIndent)) + line.slice(at), {}, true)
      continue
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed)
    const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line)
    if (
      !trimmed ||
      /^([-*_])[ \t]*(?:\1[ \t]*){2,}$/.test(trimmed) ||
      /^[\s:|-][\s:-]*\|[\s:|-]*$/.test(trimmed)
    ) {
      open = false
    } else if (heading) {
      // The optional closing run of #s is syntax; `C#` and `\#` stay text.
      push((heading[2] ?? '').replace(/(?<=^|[ \t])#+$/, '').trimEnd(), {
        heading: heading[1]?.length ?? 1
      })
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
      const paragraph = paragraphs.at(-1)
      if (paragraph) {
        paragraph.end = length
      }
      spans.push(...joined.spans)
    } else {
      push(trimmed.replace(/^>\s?/, ''))
      open = !trimmed.startsWith('|')
    }
    hardBreak = hardBreaks.get(index)
  }
  return { text: out.join('\n'), paragraphs, spans }
}

/** The batchUpdate requests that insert `markdown` at `index`, styled, after an optional new line. */
export async function appendRequests(
  markdown: string,
  index: number,
  newParagraph: boolean
): Promise<unknown[]> {
  const converted = await markdownToDocText(markdown)
  if (converted.text.length === 0) {
    return []
  }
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
  for (const paragraph of converted.paragraphs) {
    if (paragraph.heading) {
      requests.push({
        updateParagraphStyle: {
          range: range(paragraph),
          paragraphStyle: { namedStyleType: `HEADING_${paragraph.heading}` },
          fields: 'namedStyleType'
        }
      })
    }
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
