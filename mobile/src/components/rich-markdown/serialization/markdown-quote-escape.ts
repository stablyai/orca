import { scanInlineCodeSpans } from './markdown-block-code-spans'
import { escapeFenceLikeLine } from './markdown-code-fence'
import { HEADING_LINE, isBlockStart, isThematicBreak } from './markdown-list-parse'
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
    escape(
      line: string,
      pass: number,
      sweep: boolean,
      safeOpeners: Set<number> | undefined,
      oldLineOffset: number
    ): [string, number] {
      // A lazy `===` is paragraph text; writing its quote marker must not turn it into a heading.
      if (pass === 0 && oldLineOffset > 0 && /^ {0,3}=+[ \t]*$/.test(line)) {
        const at = line.indexOf('=')
        return [`${line.slice(0, at)}&#61;${line.slice(at + 1)}`, at]
      }
      const qPrefix = line.match(QUOTE_PREFIX)![0]
      const afterQ = line.slice(qPrefix.length)
      if (
        pass === 0 &&
        (qPrefix || indentedCodeAllowed) &&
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
