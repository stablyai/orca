import { columnLetters, columnNumber } from '../../shared/google/sheets-a1'
import { GoogleToolError } from './google-api-client'

/** Sheets `USER_ENTERED` strips one leading apostrophe (the force-text prefix) on write. */
export function normalizeUpsertInputKey(rawText: string): string {
  return (rawText.startsWith("'") ? rawText.slice(1) : rawText).trim()
}

/** Text Sheets reads as a plain number, never as a formula. */
export const SHEETS_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i

/** Whether Sheets would show `text` differently after storing it as a number: 15 digits, `1e-7` as `1.00E-07`. */
function changesAsNumber(text: string): boolean {
  return (
    SHEETS_NUMBER.test(text) &&
    (/e/i.test(text) || String(Number(Number(text).toPrecision(15))) !== text)
  )
}

/**
 * Sheets would store `007` as 7, `1.10` as 1.1, `1e-7` without lowercase `e`, or keep a leading `'`
 * in a Plain text column, so the next upsert would not find the row.
 */
export function newKeyNeedsText(cell: unknown): boolean {
  if (typeof cell === 'string' && cell.startsWith("'")) {
    return normalizeUpsertInputKey(cell).length > 0
  }
  // An unsafe integer has already lost digits, so it is not kept as text.
  const text = typeof cell === 'string' || Number.isSafeInteger(cell) ? String(cell).trim() : ''
  return /^[+-]?\d{16,}$/.test(text) || changesAsNumber(text)
}

export function createUpsertRowIndex(keys: readonly string[], column: string): Map<string, number> {
  const rows = new Map<string, number>()
  for (const key of keys) {
    if (!key) {
      throw new GoogleToolError(`A row has no value in the key column ${column}.`)
    }
    if (rows.has(key)) {
      throw new GoogleToolError(
        `Duplicate input key ${JSON.stringify(key)}. Keep one input row per key; nothing changed.`
      )
    }
    rows.set(key, -1)
  }
  return rows
}

/** The key column by its exact header, else a unique one ignoring case, else by letter. */
export function keyColumn(header: string[], key: string, firstColumn: number): number {
  const wanted = key.trim()
  const columnsWhere = (matches: (name: string) => boolean) =>
    header.flatMap((name, index) => (matches(name) ? [index] : []))
  const exact = columnsWhere((name) => name === wanted)
  const named =
    exact.length > 0 ? exact : columnsWhere((name) => name.toLowerCase() === wanted.toLowerCase())
  if (named.length > 1) {
    const columns = named.map((index) => columnLetters(firstColumn + index)).join(', ')
    throw new GoogleToolError(
      `Multiple columns match "${key}" (${columns}). Use a unique header or a column letter.`
    )
  }
  if (named.length === 1) {
    return named[0]
  }
  if (/^[A-Za-z]{1,3}$/.test(wanted)) {
    const index = columnNumber(wanted) - firstColumn
    if (index >= 0) {
      return index
    }
  }
  throw new GoogleToolError(
    `No column "${key}". Use a header from row 1 (${header.filter(Boolean).join(', ') || 'none'}) or a column letter.`
  )
}
