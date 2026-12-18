// Line-only block-start classification shared by Rich block parsing.
import { isFenceOpener } from './telegram-markdown-code'
import { DIVIDER_RE, matchListLine } from './telegram-rich-lists'
import { isTableBodyLine, parseTableAlignments } from './telegram-rich-tables'

export const HEADING_RE = /^(#{1,6})\s+(.+)$/
export const QUOTE_RE = /^\s*>\s?/

export function isBlockStart(lines: readonly string[], i: number): boolean {
  const line = lines[i] ?? ''
  return (
    !line.trim() ||
    DIVIDER_RE.test(line) ||
    HEADING_RE.test(line) ||
    QUOTE_RE.test(line) ||
    matchListLine(line) !== null ||
    isFenceOpener(line) ||
    (parseTableAlignments(line, lines[i + 1] ?? '') !== null && isTableBodyLine(lines[i + 2] ?? ''))
  )
}
