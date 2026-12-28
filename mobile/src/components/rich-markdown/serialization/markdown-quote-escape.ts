import { scanInlineCodeSpans } from './markdown-block-code-spans'
import { escapeFenceLikeLine } from './markdown-code-fence'
import {
  HEADING_LINE,
  HTML_BLOCK_OPEN,
  isBlockStart,
  isThematicBreak,
  leadingIndentWidth,
  markerContentColumn,
  parseListLine,
  type ParsedListItem
} from './markdown-list-parse'
import { isTableSeparator } from './markdown-table-rows'

const QUOTE_PREFIX = /^(?: {0,3}>\s?)*/
const QUOTE_OR_LIST_PREFIX =
  /^(?: {0,3}>\s?|\s*(?:[-*+]|\d+[.)])[^\S\r\n\u2028\u2029]+(?!\[[ xX]\][^\S\r\n\u2028\u2029]))*/

export function takeWindow(
  sorted: number[],
  state: { i: number },
  start: number,
  end: number
): number[] {
  const out: number[] = []
  while (state.i < sorted.length && sorted[state.i]! < start) {
    state.i++
  }
  while (state.i < sorted.length && sorted[state.i]! < end) {
    out.push(sorted[state.i++]! - start)
  }
  return out
}

// Tracks when a blockquote paragraph line can open indented `<pre>` (after `>`, heading, rule, empty quote, or table).
export function createQuoteEscaper() {
  let indentedCodeAllowed = false
  let inTable = false
  let nextIsTableSep = false
  return {
    opensCode: () => indentedCodeAllowed,
    escape(
      line: string,
      pass: number,
      sweep: boolean,
      safeOpeners: Set<number> | undefined,
      oldLineOffset: number,
      continuesItem = false
    ): [string, number] {
      const qPrefix = line.match(QUOTE_PREFIX)![0]
      const afterQ = line.slice(qPrefix.length)
      if (
        pass === 0 &&
        (qPrefix || (indentedCodeAllowed && !continuesItem)) &&
        /^(?: {4}| {0,3}\t)/.test(afterQ) &&
        !/^[ \t]*$/.test(afterQ)
      ) {
        const entity = afterQ[0] === '\t' ? '&#9;' : '&#32;'
        return [`${qPrefix}${entity}${afterQ.slice(1)}`, qPrefix.length]
      }
      const prefix = line.match(QUOTE_OR_LIST_PREFIX)![0]
      const len = line.length - line.slice(prefix.length).trimStart().length
      if (len === 0) {
        return [line, -1]
      }
      const [e, o] = escapeFenceLikeLine(line.slice(len), sweep, safeOpeners, oldLineOffset + len)
      return o !== -1 ? [line.slice(0, len) + e, len + o] : [line, -1]
    },
    track(line: string, nextLine: string | undefined): void {
      if (nextIsTableSep) {
        nextIsTableSep = false
        inTable = indentedCodeAllowed = true
      } else if (inTable && line.includes('|') && !isBlockStart(line)) {
        indentedCodeAllowed = true
      } else {
        inTable = false
        const startsTable =
          nextLine !== undefined && !isBlockStart(line) && isTableSeparator(line, nextLine)
        nextIsTableSep = startsTable
        indentedCodeAllowed =
          !startsTable &&
          (Boolean(line.match(HEADING_LINE)?.[2]?.trim()) ||
            isThematicBreak(line) ||
            /^ {0,3}>[ \t]*$/.test(line))
      }
    }
  }
}

const startsBlock = (text: string, inParagraph = false) =>
  isBlockStart(text, inParagraph) || HTML_BLOCK_OPEN.test(text)

// A tag's block runs to the next blank line, so no list opens in it; a comment's block ends at `-->`.
const opensTagBlock = (text: string) => /^<\/?[a-z]/i.test(text) && HTML_BLOCK_OPEN.test(text)

// A quote kept as text may hold a list. Lists the lines whose indent, within 4 columns of the open item's text, is no code.
export function quotedItemLines(markdown: string): Set<number> {
  const itemLines = new Set<number>()
  const columns: number[] = []
  const innermost = () => columns.at(-1) ?? 0
  const closeItems = (width: number) => {
    while (innermost() > width) {
      columns.pop()
    }
  }
  const lines = markdown.split(/\r\n?|\n/)
  let quote = createQuoteEscaper()
  let afterBlank = false
  let inParagraph = false
  let inHtml = false
  let belowHtml = false
  for (const [index, line] of lines.entries()) {
    const text = line.trimStart()
    if (!text) {
      quote = createQuoteEscaper()
      afterBlank = true
      inParagraph = false
      inHtml = false
      belowHtml = false
      continue
    }
    const width = leadingIndentWidth(line)
    const listOpen = columns.length > 0
    const opensCode = width > 0 && (afterBlank || (width >= 4 && quote.opensCode()))
    afterBlank = false
    // Four columns past the item's text, a line only continues the paragraph above it.
    const starts: boolean =
      !(inParagraph && width >= innermost() + 4) &&
      startsBlock(text, (inParagraph || belowHtml) && innermost() <= width)
    inHtml &&= width >= innermost()
    // A wrapped line may sit left of its item's text without ending it.
    if (opensCode || starts || !inParagraph) {
      closeItems(width)
    }
    if (opensCode && !(listOpen && width < innermost() + 4)) {
      // The spelled-out indent makes its line a paragraph outside every item.
      columns.length = 0
      inParagraph = true
      quote.track(`&#32;${line.slice(1)}`, lines[index + 1] || undefined)
      continue
    }
    if (listOpen && width < innermost() + 4) {
      itemLines.add(index)
    }
    const item: ParsedListItem | null =
      starts && !inHtml && !isThematicBreak(text) && width < innermost() + 4
        ? parseListLine(text)
        : null
    // An item that starts empty ends at the next blank line, and the editor ends an empty task at the next line.
    const opensItem = item?.text.trim() || (item?.task != null && !lines[index + 1]?.trim())
    const column = opensItem ? markerContentColumn(line) : null
    const content = item?.text ?? text
    inHtml ||= opensTagBlock(content)
    belowHtml = HTML_BLOCK_OPEN.test(content)
    if (column) {
      columns.push(column)
    }
    inParagraph = !(item ? startsBlock(item.text) : starts || inHtml)
    quote.track(line, lines[index + 1] || undefined)
  }
  return itemLines
}

const ESCAPE_ENTITY = /&amp;#(?:9|32|96|126);/g
const RAW_ESCAPE_ENTITY = /&#(?:9|32|96|126);/g

// True when `literal` alters or swaps any `<code>` span containing a block-escape entity (`&#9;`, `&#32;`, `&#96;`, `&#126;`).
export function literalCorruptsCodeEntity(
  source: string,
  literalHtml: string,
  structuredHtml: string
): boolean {
  if (!literalHtml.includes('&amp;#') && !structuredHtml.includes('&amp;#')) {
    return false
  }
  const entityCodeSpans = (html: string) =>
    Array.from(html.matchAll(/<code(?:\s[^>]*)?>([\s\S]*?)<\/code>/g), (match) => match[1]!).filter(
      (inner) => {
        ESCAPE_ENTITY.lastIndex = 0
        return ESCAPE_ENTITY.test(inner)
      }
    )
  const literalSpans = entityCodeSpans(literalHtml)
  const structuredSpans = entityCodeSpans(structuredHtml)
  if (
    literalSpans.length !== structuredSpans.length ||
    literalSpans.some((inner, index) => inner !== structuredSpans[index])
  ) {
    return true
  }
  if (literalSpans.length === 0) {
    return false
  }
  const count = (text: string, re: RegExp) => text.match(re)?.length ?? 0
  const inLiteralCode = literalSpans.reduce((n, inner) => n + count(inner, ESCAPE_ENTITY), 0)
  if (count(source, RAW_ESCAPE_ENTITY) <= inLiteralCode) {
    return false
  }
  let lineStart = 0
  let lineEnd = -1
  let lineSpans: Map<number, number> | null = null
  let swapped = false
  scanInlineCodeSpans(source, false, (start, end) => {
    if (swapped) {
      return
    }
    const slice = source.slice(start, end)
    RAW_ESCAPE_ENTITY.lastIndex = 0
    if (!RAW_ESCAPE_ENTITY.test(slice)) {
      return
    }
    if (/[\r\n]/.test(slice)) {
      swapped = true
      return
    }
    if (start >= lineEnd) {
      lineStart = source.lastIndexOf('\n', start - 1) + 1
      const nextBreak = source.indexOf('\n', end)
      lineEnd = nextBreak === -1 ? source.length : nextBreak
      lineSpans = new Map()
      scanInlineCodeSpans(source.slice(lineStart, lineEnd), false, (s, e) => lineSpans!.set(s, e))
    }
    if (lineSpans!.get(start - lineStart) !== end - lineStart) {
      swapped = true
    }
  })
  return swapped
}
