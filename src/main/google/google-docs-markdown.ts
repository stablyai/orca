// Markdown to Docs edits, for `orca docs append` (the Docs API takes no Markdown): headings, bullet
// and numbered lists, bold, italic, code and links. Tables and quotes go in as plain lines.

import { createMarkdownFenceTracker } from '../../shared/markdown/markdown-fence-scanner'
import { GLOB_DOUBLE_STAR_PATTERN } from '../../shared/markdown/markdown-glob-stars'
import { codeSpanEnds, IMAGE_DESTINATION, matchLinkDestination } from './google-docs-markdown-scan'
import { markdownHardBreaks } from './google-docs-hard-breaks'
import { createListNumbers } from './google-docs-list-numbers'

type Span = { start: number; end: number; bold?: true; italic?: true; code?: true; link?: string }
type Paragraph = {
  start: number
  end: number
  heading?: number
  list?: 'bullet' | 'numbered'
  /** The list level a typed-out number is indented to. */
  indentLevel?: number
}
type ParagraphStyle = Omit<Paragraph, 'start' | 'end'>

export type MarkdownText = { text: string; paragraphs: Paragraph[]; spans: Span[] }

// CommonMark's ASCII punctuation: the characters a backslash escapes.
const PUNCTUATION = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/.source
const ESCAPED_PUNCTUATION = new RegExp(String.raw`\\(${PUNCTUATION})`, 'g')
const ESCAPE_OR_BACKTICKS = new RegExp(`${ESCAPED_PUNCTUATION.source}|(\`+)`, 'g')
const LABEL = String.raw`((?:\\.|[^[\]\\])+)`
// An image goes in as a link on its alt text; a linked image keeps only its outer link.
const LINK_LABEL = String.raw`\[!\[${LABEL}\]${IMAGE_DESTINATION}\]\(|!?\[${LABEL}\]\(`
// CommonMark flanking: a literal `src/** ` or `f(**kwargs)` must not pair with a later marker.
const SAME_LINE_BOLD = String.raw`(?:(?!\\?(?:\s\*\*\S|[([{]\*\*[\p{L}\p{N}_]))(?:\\[^\n\v]|[^\\\n\v]))+?(?<!\s)`
const SAME_LINE_ITALIC = String.raw`(?:\\[^\n\v]|[^*\\\s])(?:\\[^\n\v]|[^*\\\n\v])*?(?<!\s)(?!(?<=[([{])\*+[\p{L}\p{N}_])`
// Across a wrap the rule is strict; on one line `**Note:**text` still closes.
const WRAPPED_OPENER = String.raw`(?:(?<=(?:^|(?!\*)[\s\p{P}\p{S}])\*{1,3})|(?![\p{P}\p{S}]))`
const WRAPPED_CLOSER = String.raw`(?<!\s)(?!(?<=[\p{P}\p{S}])\*{1,3}[^\s\p{P}\p{S}])`
const WRAPPED_BOLD = String.raw`${WRAPPED_OPENER}(?:(?!\\?(?:\s\*\*\S|(?!\\)[\p{P}\p{S}]\*\*[^\s\p{P}\p{S}]))(?:\\.|[^\\]))+?${WRAPPED_CLOSER}`
const WRAPPED_ITALIC = String.raw`(?<!(?<!\\)\*\*)${WRAPPED_OPENER}(?:\\.|[^*\\\s])(?:\\.|[^*\\])*?${WRAPPED_CLOSER}(?!\*\*)`
const EMPHASIS = String.raw`(?!${GLOB_DOUBLE_STAR_PATTERN})\*\*(?!\s)((?:${SAME_LINE_BOLD}|${WRAPPED_BOLD})(?!${GLOB_DOUBLE_STAR_PATTERN})(?=\*\*))\*\*|(?<![\p{L}\p{M}\p{N}_])__(?!\s)((?:\\.|(?!__)[^\\])+?)(?<!\s)__(?!_*[\p{L}\p{M}\p{N}])|(?:(?<!(?<!\\)\*)|(?=\*[\p{L}\p{M}\p{N}]))\*((?:${SAME_LINE_ITALIC}|${WRAPPED_ITALIC})(?!${GLOB_DOUBLE_STAR_PATTERN}))\*|(?<![\p{L}\p{M}\p{N}_])_((?:\\.|[^_\\\s])(?:\\.|[^_\\])*?)(?<!\s)_(?!_*[\p{L}\p{M}\p{N}])`
const INLINE = new RegExp(`${ESCAPE_OR_BACKTICKS.source}|${EMPHASIS}`, 'gsu')
const LABEL_INLINE = new RegExp(INLINE)
const LINKS = new RegExp(`${ESCAPE_OR_BACKTICKS.source}|${LINK_LABEL}`, 'gsu')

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

// Hide delimiters inside links from outer emphasis without changing UTF-16 offsets.
function scanLinks(line: string, codeEnds: Map<number, number>) {
  const links: { start: number; end: number; label: string; url: string }[] = []
  let masked = ''
  let last = 0
  let failedLinkRunEnd = -1
  LINKS.lastIndex = 0
  for (let match = LINKS.exec(line); match; match = LINKS.exec(line)) {
    const [, , ticks, linkedImage, label] = match
    const linkText = linkedImage ?? label
    if (linkText === undefined) {
      if (ticks !== undefined) {
        LINKS.lastIndex = codeEnds.get(match.index) ?? LINKS.lastIndex
      }
      continue
    }
    const destStart = LINKS.lastIndex
    const link = destStart < failedLinkRunEnd ? undefined : matchLinkDestination(line, destStart)
    if (!link || 'failedRunEnd' in link) {
      failedLinkRunEnd = link?.failedRunEnd ?? failedLinkRunEnd
      LINKS.lastIndex = match.index + 1
      continue
    }
    links.push({ start: match.index, label: linkText, ...link })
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
    while (nextLink < links.length && links[nextLink]!.start < to) {
      const link = links[nextLink++]!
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
    const [whole, escaped, ticks, bold1, bold2, italic1, italic2] = match
    const codeEnd = ticks === undefined ? undefined : codeEnds.get(match.index)
    if (ticks !== undefined && codeEnd === undefined) {
      continue
    }
    const marker = (bold1 ?? bold2) === undefined ? 1 : 2
    if (
      (bold1 ?? bold2 ?? italic1 ?? italic2) !== undefined &&
      /[\n\v]/.test(whole) &&
      endsInsideCode(masked, match.index + marker, marks.lastIndex - marker, codeEnds)
    ) {
      marks.lastIndex = match.index + marker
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
      const code = line.slice(match.index + ticks.length, last - ticks.length).replaceAll('\n', ' ')
      // CommonMark strips one space from each side when both are there, unless it is all spaces.
      const padded = code.startsWith(' ') && code.endsWith(' ') && /[^ ]/.test(code)
      text += padded ? code.slice(1, -1) : code
      spans.push({ start, end: offset + text.length, code: true })
      continue
    }
    append(match.index + marker, last - marker, decodeInlineText)
    const end = offset + text.length
    spans.push(marker === 2 ? { start, end, bold: true } : { start, end, italic: true })
  }
  append(last, line.length)
  return { text, spans }
}

const TABLE_DELIMITER = /^[\s:|-][\s:-]*\|[\s:|-]*$/

function startsTable(header = '', next = ''): boolean {
  return header.includes('|') && TABLE_DELIMITER.test(next.trim())
}

// A blank line, quote, heading, list item or rule.
const TABLE_END = /^(?:$|>|#{1,6}\s|(?:[-*+]|\d+[.)])(?:\s|$)|([-*_])[ \t]*(?:\1[ \t]*){2,}$)/

function isInTable(wasInTable: boolean, trimmed: string, above?: string): boolean {
  return startsTable(above, trimmed) || (wasInTable && !TABLE_END.test(trimmed))
}

/** Whether a `===` or `---` line may make this line a heading: not a quote or a short table row. */
function isUnderlinable(trimmed: string, inTable: boolean, above = ''): boolean {
  return (
    !trimmed.startsWith('>') &&
    !TABLE_DELIMITER.test(above) &&
    !(inTable && !above.trim().startsWith('|'))
  )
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

/** Where a list item's text starts; five or more spaces after the marker belong to the text. */
function itemTextColumn(line: string, marker: string): number {
  const afterMarker = indentation(line).column + marker.length
  const text = indentation(line.replace(marker, ' '.repeat(marker.length))).column
  return text - afterMarker > 4 || line.trim() === marker ? afterMarker + 1 : text
}

/** The line that closes a leading `---` block, or -1. */
function frontMatterEndLine(lines: string[]): number {
  return lines[0]?.trim() === '---'
    ? lines.findIndex((line, index) => index > 0 && line.trimEnd() === '---')
    : -1
}

export async function markdownToDocText(markdown: string): Promise<MarkdownText> {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const hardBreaks = await markdownHardBreaks(lines)
  const frontMatterEnd = frontMatterEndLine(lines)
  const paragraphs: Paragraph[] = []
  const spans: Span[] = []
  const out: string[] = []
  // Where the items around the current one are indented, outermost first.
  const listColumns: number[] = []
  const listNumbers = createListNumbers()
  let length = 0
  const fence = createMarkdownFenceTracker()
  // A fence nested in a list item is indented; its code lines drop that many columns.
  let fenceIndent = 0
  // A soft-wrapped line continues the paragraph or list item above it.
  let open: 'paragraph' | 'item' | false = false
  let hardBreak: 'spaces' | 'backslash' | undefined
  // Held until its last line, so a style, link or code span can wrap onto the next line.
  // A soft wrap stays `\n` in it until written.
  let pending: { line: string; style: ParagraphStyle } | undefined
  // Only a paragraph outside a quote or table takes a `===` or `---` line under it as its heading mark.
  let underlinable = false
  let inTable = false
  const write = (line: string, style: ParagraphStyle, raw: boolean) => {
    const start = length + (out.length ? 1 : 0)
    const shown = raw ? { text: line, spans: [] } : inline(line, start)
    out.push(shown.text.replaceAll('\n', ' '))
    length = start + shown.text.length
    paragraphs.push({ start, end: length, ...style })
    spans.push(...shown.spans)
    if (raw) {
      spans.push({ start, end: length, code: true })
    }
  }
  const flush = () => {
    if (pending) {
      write(pending.line, pending.style, false)
      pending = undefined
    }
  }
  const push = (line: string, style: ParagraphStyle = {}) => {
    flush()
    if (style.list !== 'numbered') {
      listNumbers.interrupt()
    }
    pending = { line, style }
  }
  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim()
    const inCode = fence.insideFence
    if (!inCode || /^\s*(?:`{3,}|~{3,})[ \t]*$/.test(line)) {
      // Docs accepts backticks at any indentation. Tildes follow the shared scanner.
      fence.consume(trimmed.startsWith('```') ? trimmed : line.trimEnd())
    }
    if (inCode !== fence.insideFence) {
      inTable = false
      fenceIndent = indentation(line).column
      listNumbers.endListsAt(fenceIndent)
      open = false
      continue
    }
    if (inCode) {
      const { at, column } = indentation(line, fenceIndent)
      // A tab that crosses the fence's column keeps the rest of its width as spaces.
      flush()
      listNumbers.interrupt()
      write(' '.repeat(Math.max(0, column - fenceIndent)) + line.slice(at), {}, true)
      continue
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed)
    const divider = /^([-*_])[ \t]*(?:\1[ \t]*){2,}$/.test(trimmed)
    const item = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/.exec(line)
    inTable = isInTable(inTable, trimmed, lines[index - 1])
    const tableRow = trimmed.startsWith('|') || (inTable && trimmed.includes('|'))
    const underline = index > frontMatterEnd && /^ {0,3}(?:(=+)|-+)[ \t]*$/.exec(line)
    if (
      underline &&
      open === 'paragraph' &&
      pending &&
      underlinable &&
      // A line outside a list item can't underline a paragraph inside it.
      listColumns.every((column) => column < indentation(line).column)
    ) {
      pending.style = { heading: underline[1] ? 1 : 2 }
      open = false
    } else if (!trimmed || divider || TABLE_DELIMITER.test(trimmed)) {
      open = false
    } else if (heading) {
      // The optional closing run of #s is syntax; `C#` and `\#` stay text.
      push((heading[2] ?? '').replace(/(?<=^|[ \t])#+$/, '').trimEnd(), {
        heading: heading[1]?.length ?? 1
      })
      open = false
    } else if (item) {
      const { column } = indentation(line)
      while (listColumns.length > 0 && column < listColumns.at(-1)! + 2) {
        listColumns.pop()
      }
      const level = listColumns.length
      const marker = item[2] ?? ''
      const { number, countedByDocs } = listNumbers.next(
        marker,
        level,
        itemTextColumn(line, marker)
      )
      listColumns.push(column)
      if (countedByDocs) {
        // Nesting goes in as leading tabs, which Docs turns into list levels.
        push(`${'\t'.repeat(level)}${item[3] ?? ''}`, {
          list: number === undefined ? 'bullet' : 'numbered'
        })
      } else {
        // The Docs API starts every list at 1, so any other number goes in as text.
        push(`${number}. ${item[3] ?? ''}`, { indentLevel: level })
      }
      open = item[3] ? 'item' : false
    } else if (
      open &&
      pending &&
      !tableRow &&
      !startsTable(trimmed, lines[index + 1]) &&
      // A quote or an empty item under a list item doesn't wrap it.
      !(open === 'item' && /^(?:>|(?:[-*+]|\d+[.)])$)/.test(trimmed))
    ) {
      // A vertical tab is Docs' line break inside the same paragraph.
      const above = hardBreak === 'backslash' ? pending.line.slice(0, -1) : pending.line
      pending.line = `${above}${hardBreak ? '\v' : '\n'}${trimmed.replace(/^>\s?/, '')}`
      underlinable &&= !trimmed.startsWith('>')
      hardBreak = hardBreaks.get(index)
      continue
    } else {
      push(trimmed.replace(/^>\s?/, ''))
      open = tableRow ? false : 'paragraph'
      underlinable = isUnderlinable(trimmed, inTable, lines[index - 1])
    }
    if (divider || (trimmed && !item)) {
      listNumbers.endListsAt(indentation(line).column)
    }
    // An unindented block that is no list item ends the list.
    if (!item && /^\S/.test(line)) {
      listColumns.length = 0
    }
    hardBreak = hardBreaks.get(index)
  }
  flush()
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
    { deleteParagraphBullets: { range: all } },
    {
      updateParagraphStyle: {
        range: all,
        paragraphStyle: { namedStyleType: 'NORMAL_TEXT' },
        fields: 'namedStyleType,indentFirstLine,indentStart'
      }
    },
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
    if (paragraph.indentLevel !== undefined) {
      // Where Docs puts a list item's number and its wrapped lines.
      const indentFirstLine = { magnitude: 18 + 36 * paragraph.indentLevel, unit: 'PT' }
      const indentStart = { magnitude: 36 + 36 * paragraph.indentLevel, unit: 'PT' }
      requests.push({
        updateParagraphStyle: {
          range: range(paragraph),
          paragraphStyle: { indentFirstLine, indentStart },
          fields: 'indentFirstLine,indentStart'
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
