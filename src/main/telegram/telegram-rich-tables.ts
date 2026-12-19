// GFM Markdown table parser -> Telegram InputRichBlockTable (official 20-column cap + is_compact).
import { isFenceOpener } from './telegram-markdown-code'
import { parseInlineRichText } from './telegram-rich-inline'
import { DIVIDER_RE, matchListLine } from './telegram-rich-lists'
import { TELEGRAM_RICH_MAX_BLOCKS } from './telegram-rich-metrics'
import type {
  TelegramInputRichBlockTable,
  TelegramRichBlockTableCell,
  TelegramRichTableAlign
} from './telegram-rich-types'

export const TELEGRAM_RICH_MAX_TABLE_COLUMNS = 20
export const TELEGRAM_RICH_COMPACT_TABLE_MIN_COLUMNS = 4
export const TELEGRAM_RICH_MAX_TABLE_BODY_ROWS = TELEGRAM_RICH_MAX_BLOCKS - 2

const TABLE_DELIM_CELL_RE = /^:?-+:?$/
const TABLE_HEADING_RE = /^\s*#{1,6}\s/
const TABLE_QUOTE_RE = /^\s*>/

export function isTableBodyLine(line: string): boolean {
  if (line.trim() === '') {
    return false
  }
  if (
    TABLE_HEADING_RE.test(line) ||
    TABLE_QUOTE_RE.test(line) ||
    DIVIDER_RE.test(line) ||
    matchListLine(line) !== null ||
    isFenceOpener(line)
  ) {
    return false
  }
  return true
}

function parseTableRow(line: string): string[] {
  const trimmed = line
    .trim()
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '')
  return trimmed.split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, '|'))
}

export function parseTableAlignments(
  header: string,
  delim: string
): TelegramRichTableAlign[] | null {
  if (!header.includes('|') || !delim.includes('|')) {
    return null
  }
  const headers = parseTableRow(header)
  const delims = parseTableRow(delim)
  if (
    delims.length < 1 ||
    delims.length !== headers.length ||
    !delims.every((cell) => TABLE_DELIM_CELL_RE.test(cell))
  ) {
    return null
  }
  return delims.map((cell) =>
    cell.startsWith(':') && cell.endsWith(':') ? 'center' : cell.endsWith(':') ? 'right' : 'left'
  )
}

export type ReadMarkdownTableResult =
  | { kind: 'table'; block: TelegramInputRichBlockTable; nextLine: number }
  | { kind: 'oversized'; nextLine: number }
  | { kind: 'over_budget'; nextLine: number }
  | { kind: 'lossy_row'; nextLine: number }

/** Reads a GFM table starting at lines[start]; returns null for header-only or non-table text. */
export function readMarkdownTableBlock(
  lines: readonly string[],
  start: number
): ReadMarkdownTableResult | null {
  const headerLine = lines[start] ?? ''
  const alignments = parseTableAlignments(headerLine, lines[start + 1] ?? '')
  if (!alignments) {
    return null
  }
  const bodyLines: string[] = []
  let bodyCount = 0
  let overBudget = false
  let j = start + 2
  while (j < lines.length && isTableBodyLine(lines[j] ?? '')) {
    if (bodyCount < TELEGRAM_RICH_MAX_TABLE_BODY_ROWS) {
      bodyLines.push(lines[j] ?? '')
    } else {
      overBudget = true
    }
    bodyCount += 1
    j += 1
  }
  if (bodyCount === 0) {
    return null
  }
  const headers = parseTableRow(headerLine)
  if (headers.length > TELEGRAM_RICH_MAX_TABLE_COLUMNS) {
    return { kind: 'oversized', nextLine: j }
  }
  if (overBudget) {
    return { kind: 'over_budget', nextLine: j }
  }
  const parsedRows = bodyLines.map((row) => parseTableRow(row))
  // Rich conversion must be lossless; bail out so delivery falls back rather than dropping cells.
  if (parsedRows.some((vals) => vals.length > headers.length)) {
    return { kind: 'lossy_row', nextLine: j }
  }
  const makeCell = (raw: string, col: number, isHeader: boolean): TelegramRichBlockTableCell => {
    const trimmed = raw.trim()
    return {
      ...(trimmed ? { text: parseInlineRichText(trimmed) } : {}),
      ...(isHeader ? { is_header: true as const } : {}),
      align: alignments[col] ?? 'left',
      valign: 'middle'
    }
  }
  const cells: TelegramRichBlockTableCell[][] = [
    headers.map((header, col) => makeCell(header, col, true))
  ]
  for (const vals of parsedRows) {
    cells.push(headers.map((_h, col) => makeCell(vals[col] ?? '', col, false)))
  }
  const block: TelegramInputRichBlockTable = {
    type: 'table',
    cells,
    is_bordered: true,
    is_striped: true,
    ...(headers.length >= TELEGRAM_RICH_COMPACT_TABLE_MIN_COLUMNS ? { is_compact: true } : {})
  }
  return { kind: 'table', block, nextLine: j }
}
