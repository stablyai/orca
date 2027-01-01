// Markdown to Docs edits, for `orca docs append` (the Docs API takes no Markdown): headings, bullet
// and numbered lists, bold, italic, code and links. Tables and quotes go in as plain lines.

import { createMarkdownFenceTracker } from '#shared/markdown/markdown-fence-scanner'
import { inline, type Span } from './google-docs-markdown-inline'
import { markdownHardBreaks } from './google-docs-hard-breaks'
import { createListNumbers } from './google-docs-list-numbers'

type Paragraph = {
  start: number
  end: number
  heading?: number
  list?: 'bullet' | 'numbered'
  /** The list level a typed-out number is indented to. */
  indentLevel?: number
}
type ParagraphStyle = Omit<Paragraph, 'start' | 'end'>

type MarkdownText = { text: string; paragraphs: Paragraph[]; spans: Span[] }

const TABLE_DELIMITER = /^[\s:|-][\s:-]*\|[\s:|-]*$/

function startsTable(header = '', next = ''): boolean {
  return header.includes('|') && TABLE_DELIMITER.test(next.trim())
}

// A blank line, quote, heading, list item or rule.
const TABLE_END = /^(?:$|>|#{1,6}\s|(?:[-*+]|\d+[.)])(?:\s|$)|([-*_])[ \t]*(?:\1[ \t]*){2,}$)/

const QUOTE_MARKS = /^(?:>\s?)+/
const QUOTED_ITEM = /^\s*(?:[-*+]|\d{1,9}[.)])\s/
const QUOTED_ITEM_MARKS = /^(?:\s*(?:[-*+]|\d{1,9}[.)])\s)+/
const QUOTED_BLOCK = /^\s*(?:#{1,6}\s|[-*+]\s|1[.)]\s|\|)/

/** Tells the lines of a quote that stand alone from those that wrap the line above. */
function createQuotedLines() {
  // How the paragraph being collected began, without its quote marks.
  let above = ''
  // Code in a quote stays one code span, so its lines are never read as blocks.
  let fence = createMarkdownFenceTracker()
  return {
    startParagraph(line: string): void {
      above = line.replace(QUOTE_MARKS, '')
    },
    next(line: string): 'blank' | 'separate' | undefined {
      if (!line.startsWith('>')) {
        fence = createMarkdownFenceTracker()
        return undefined
      }
      const quoted = line.replace(QUOTE_MARKS, '')
      const wasInCode = fence.insideFence
      // Code in a quoted list item is indented, or opens right after the item's marker.
      fence.consume((wasInCode ? quoted : quoted.replace(QUOTED_ITEM_MARKS, '')).trim())
      if (wasInCode) {
        return undefined
      }
      if (quoted === '') {
        return 'blank'
      }
      return QUOTED_BLOCK.test(quoted) ||
        /^(?:#{1,6}\s|\|)/.test(above) ||
        // As in CommonMark, only `1.` starts a list in the middle of a paragraph.
        (QUOTED_ITEM.test(quoted) && QUOTED_ITEM.test(above))
        ? 'separate'
        : undefined
    }
  }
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
  const quotedLines = createQuotedLines()
  const write = (line: string, style: ParagraphStyle, raw: boolean) => {
    const start = length + (out.length ? 1 : 0)
    const shown = raw ? line : inline(line, start, spans)
    out.push(shown.replaceAll('\n', ' '))
    length = start + shown.length
    paragraphs.push({ start, end: length, ...style })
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
    const dashRow = inTable && TABLE_DELIMITER.test(trimmed)
    const item = dashRow ? null : /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/.exec(line)
    const tableDelimiter: boolean =
      !inTable && trimmed.includes('-') && startsTable(lines[index - 1], trimmed)
    if (!dashRow) {
      inTable = tableDelimiter || (inTable && !TABLE_END.test(trimmed))
    }
    const tableRow = trimmed.startsWith('|') || (inTable && trimmed.includes('|'))
    const quotedLine = quotedLines.next(trimmed)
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
    } else if (
      !trimmed ||
      quotedLine === 'blank' ||
      divider ||
      tableDelimiter ||
      // A blank table row, like the empty header of a headerless table.
      (TABLE_DELIMITER.test(trimmed) && !trimmed.includes('-'))
    ) {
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
      !(open === 'item' && /^(?:>|(?:[-*+]|\d+[.)])$)/.test(trimmed)) &&
      (hardBreak || quotedLine !== 'separate')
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
      quotedLines.startParagraph(trimmed)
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
  // Font size is kept so the text still matches a body someone resized by hand.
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
      updateTextStyle: {
        range: all,
        textStyle: {},
        fields:
          'bold,italic,underline,strikethrough,smallCaps,baselineOffset,foregroundColor,backgroundColor,link,weightedFontFamily'
      }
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
