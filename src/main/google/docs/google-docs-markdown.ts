// Markdown to Docs edits, for `orca docs append` (the Docs API takes no Markdown): headings, bullet
// and numbered lists, bold, italic, code and links. Tables and quotes go in as plain lines.

import { createMarkdownFenceTracker } from '#shared/markdown/markdown-fence-scanner'
import { decodeMarkdownEntity } from '#shared/text/html-entities'
import { GLOB_DOUBLE_STAR_PATTERN, maskQuotedGlobMarks } from '#shared/markdown/markdown-glob-stars'
import {
  codeSpanEnds,
  IMAGE_DESTINATION,
  matchLinkDestination,
  matchPlainDestination
} from './google-docs-markdown-scan'
import { markdownHardBreaks, type HardBreak } from './google-docs-hard-breaks'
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

type MarkdownText = { text: string; paragraphs: Paragraph[]; spans: Span[] }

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
const SAME_LINE_ITALIC = String.raw`(?:\\[^\n\v]|[^*\\\s])(?:\\[^\n\v]|[^*\\\n\v])*?(?<!\s)(?!(?<=[([{])\*+[\p{L}\p{N}_])`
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

/** Removes inline marks and adds their styles at offsets in the resulting text. */
function inline(line: string, offset: number, spans: Span[], marks = INLINE): string {
  const codeEnds = codeSpanEnds(line)
  let text = ''
  let last = 0
  let failedLinkRunEnd = -1
  const markup = marks === ESCAPE_OR_BACKTICKS ? line : maskQuotedGlobMarks(line)
  marks.lastIndex = 0
  for (let match = marks.exec(markup); match; match = marks.exec(markup)) {
    const [whole, escaped, ticks, bold1, bold2, italic1, italic2, linkedImage, label] = match
    const linkText = linkedImage ?? label
    const codeEnd = ticks === undefined ? undefined : codeEnds.get(match.index)
    if (ticks !== undefined && codeEnd === undefined) {
      continue
    }
    const marker = (bold1 ?? bold2) === undefined ? 1 : 2
    if (
      (bold1 ?? bold2 ?? italic1 ?? italic2) !== undefined &&
      codeEnds.size > 0 &&
      endsInsideCode(line, match.index + marker, marks.lastIndex - marker, codeEnds)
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
    if (link && linkText !== undefined) {
      const from = match.index + (linkedImage ? 3 : whole.startsWith('!') ? 2 : 1)
      const shown = inline(line.slice(from, from + linkText.length), start, spans, LABEL_INLINE)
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
    text += inline(
      line.slice(match.index + marker, last - marker),
      start,
      spans,
      ESCAPE_OR_BACKTICKS
    )
    const end = offset + text.length
    spans.push(
      bold1 !== undefined || bold2 !== undefined
        ? { start, end, bold: true }
        : { start, end, italic: true }
    )
  }
  return text + line.slice(last)
}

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

/** Follows the lines of a table, which begins at the dashes under its header. */
function createTableLines() {
  let inTable = false
  return {
    end(): void {
      inTable = false
    },
    next(trimmed: string, above: string | undefined) {
      const dashRow = inTable && TABLE_DELIMITER.test(trimmed)
      const delimiter = !inTable && trimmed.includes('-') && startsTable(above, trimmed)
      if (!dashRow) {
        inTable = delimiter || (inTable && !TABLE_END.test(trimmed))
      }
      const row = trimmed.startsWith('|') || (inTable && trimmed.includes('|'))
      return { inTable, dashRow, delimiter, row }
    }
  }
}

/** The level of an item indented to `column`; `listColumns` then ends with that item. */
function enterListItem(listColumns: number[], column: number): number {
  while (listColumns.length > 0 && column < listColumns.at(-1)! + 2) {
    listColumns.pop()
  }
  return listColumns.push(column) - 1
}

/** Writes the paragraphs. The last one is held until its last line, so a style, link or code span
 *  can wrap onto the next line; a soft wrap stays `\n` in it until written. */
function createDocTextWriter(listNumbers: ReturnType<typeof createListNumbers>) {
  const paragraphs: Paragraph[] = []
  const spans: Span[] = []
  const out: string[] = []
  let length = 0
  let held: { line: string; style: ParagraphStyle } | undefined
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
    if (held) {
      write(held.line, held.style, false)
      held = undefined
    }
  }
  return {
    begin(line: string, style: ParagraphStyle = {}): void {
      flush()
      if (style.list !== 'numbered') {
        listNumbers.interrupt()
      }
      held = { line, style }
    },
    /** A line under the held paragraph makes it a heading. */
    makeHeading(level: number): void {
      if (held) {
        held.style = { heading: level }
      }
    },
    wrap(line: string, hardBreak: HardBreak | undefined): void {
      if (held) {
        // A vertical tab is Docs' line break inside the same paragraph.
        const above = hardBreak === 'backslash' ? held.line.slice(0, -1) : held.line
        held.line = `${above}${hardBreak ? '\v' : '\n'}${line}`
      }
    },
    codeLine(line: string): void {
      flush()
      listNumbers.interrupt()
      write(line, {}, true)
    },
    finish(): MarkdownText {
      flush()
      return { text: out.join('\n'), paragraphs, spans }
    }
  }
}

export async function markdownToDocText(markdown: string): Promise<MarkdownText> {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const hardBreaks = await markdownHardBreaks(lines)
  const frontMatterEnd = frontMatterEndLine(lines)
  // Where the items around the current one are indented, outermost first.
  const listColumns: number[] = []
  const listNumbers = createListNumbers()
  const writer = createDocTextWriter(listNumbers)
  const fence = createMarkdownFenceTracker()
  // A fence nested in a list item is indented; its code lines drop that many columns.
  let fenceIndent = 0
  // A soft-wrapped line continues the paragraph or list item above it.
  let open: 'paragraph' | 'item' | false = false
  let hardBreak: HardBreak | undefined
  // Only a paragraph outside a quote or table takes a `===` or `---` line under it as its heading mark.
  let underlinable = false
  const tableLines = createTableLines()
  const quotedLines = createQuotedLines()
  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim()
    const inCode = fence.insideFence
    if (!inCode || /^\s*(?:`{3,}|~{3,})[ \t]*$/.test(line)) {
      // Docs accepts backticks at any indentation. Tildes follow the shared scanner.
      fence.consume(trimmed.startsWith('```') ? trimmed : line.trimEnd())
    }
    if (inCode !== fence.insideFence) {
      tableLines.end()
      fenceIndent = indentation(line).column
      listNumbers.endListsAt(fenceIndent)
      open = false
      continue
    }
    if (inCode) {
      const { at, column } = indentation(line, fenceIndent)
      // A tab that crosses the fence's column keeps the rest of its width as spaces.
      writer.codeLine(' '.repeat(Math.max(0, column - fenceIndent)) + line.slice(at))
      continue
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed)
    const divider = /^([-*_])[ \t]*(?:\1[ \t]*){2,}$/.test(trimmed)
    const table = tableLines.next(trimmed, lines[index - 1])
    const item = table.dashRow ? null : /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/.exec(line)
    const quotedLine = quotedLines.next(trimmed)
    const underline = index > frontMatterEnd && /^ {0,3}(?:(=+)|-+)[ \t]*$/.exec(line)
    if (
      underline &&
      open === 'paragraph' &&
      underlinable &&
      // A line outside a list item can't underline a paragraph inside it.
      listColumns.every((column) => column < indentation(line).column)
    ) {
      writer.makeHeading(underline[1] ? 1 : 2)
      open = false
    } else if (
      !trimmed ||
      quotedLine === 'blank' ||
      divider ||
      table.delimiter ||
      // A blank table row, like the empty header of a headerless table.
      (TABLE_DELIMITER.test(trimmed) && !trimmed.includes('-'))
    ) {
      open = false
    } else if (heading) {
      // The optional closing run of #s is syntax; `C#` and `\#` stay text.
      writer.begin((heading[2] ?? '').replace(/(?<=^|[ \t])#+$/, '').trimEnd(), {
        heading: heading[1]?.length ?? 1
      })
      open = false
    } else if (item) {
      const { column } = indentation(line)
      const level = enterListItem(listColumns, column)
      const marker = item[2] ?? ''
      const { number, countedByDocs } = listNumbers.next(
        marker,
        level,
        itemTextColumn(line, marker)
      )
      if (countedByDocs) {
        // Nesting goes in as leading tabs, which Docs turns into list levels.
        writer.begin(`${'\t'.repeat(level)}${item[3] ?? ''}`, {
          list: number === undefined ? 'bullet' : 'numbered'
        })
      } else {
        // The Docs API starts every list at 1, so any other number goes in as text.
        writer.begin(`${number}. ${item[3] ?? ''}`, { indentLevel: level })
      }
      open = item[3] ? 'item' : false
    } else if (
      open &&
      !table.row &&
      !startsTable(trimmed, lines[index + 1]) &&
      // A quote or an empty item under a list item doesn't wrap it.
      !(open === 'item' && /^(?:>|(?:[-*+]|\d+[.)])$)/.test(trimmed)) &&
      (hardBreak || quotedLine !== 'separate')
    ) {
      writer.wrap(trimmed.replace(/^>\s?/, ''), hardBreak)
      underlinable &&= !trimmed.startsWith('>')
      hardBreak = hardBreaks.get(index)
      continue
    } else {
      writer.begin(trimmed.replace(/^>\s?/, ''))
      open = table.row ? false : 'paragraph'
      quotedLines.startParagraph(trimmed)
      underlinable = isUnderlinable(trimmed, table.inTable, lines[index - 1])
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
  return writer.finish()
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
