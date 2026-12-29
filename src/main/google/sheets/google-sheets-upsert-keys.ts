import { columnLetters, columnNumber } from '#shared/google/sheets-a1'
import { GoogleToolError } from '../google-api-client'

/** Sheets `USER_ENTERED` strips one leading apostrophe (the force-text prefix) on write. */
export function normalizeUpsertInputKey(rawText: string): string {
  return (rawText.startsWith("'") ? rawText.slice(1) : rawText).trim()
}

/** Text Sheets reads as a plain number, never as a formula. */
export const SHEETS_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i

const LONG_INTEGER = /^[+-]?\d{16,}$/
const NUMERIC_DATE =
  /^(?:\d{1,4}[-/]\d{1,2}(?:[-/]\d{1,4})?|\d{1,4}\.\d{1,2}\.\d{1,4})(?:[T ]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2}| ?[ap]m)?)?$/i
const NAMED_MONTH_DATE =
  /^(?=.*\d)(?:\d{1,4}[ ,./-]+){0,2}(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?(?:[ ,./-]+\d{1,4}){0,2}$/i
const TIME = /^(?:\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?: ?[ap]m)?|\d{1,2} ?[ap]m)$/i
const FORMATTED_NUMBER =
  /^[+-]?(?:\p{Sc}\p{Zs}?)?(?:(?:\d{1,3}(?:[.,\p{Zs}]\d{3})+|\d+)(?:[.,]\d+)?|[.,]\d+)(?:\p{Zs}?[\p{Sc}%])?$/u

/** Whether Sheets would show `text` differently after storing it as a number: 15 digits, `1e-7` as `1.00E-07`. */
function changesAsNumber(text: string): boolean {
  return /e/i.test(text) || String(Number(Number(text).toPrecision(15))) !== text
}

/** Keep literal keys as text when Sheets could change their spelling on a USER_ENTERED write. */
export function newKeyNeedsText(cell: unknown): boolean {
  if (typeof cell === 'number') {
    const text = String(cell)
    return (
      Number.isFinite(cell) &&
      (text.includes('e') || (Number.isSafeInteger(cell) && LONG_INTEGER.test(text)))
    )
  }
  if (typeof cell !== 'string') {
    return typeof cell === 'boolean'
  }
  if (cell.startsWith("'")) {
    return normalizeUpsertInputKey(cell).length > 0
  }
  const text = cell.trim()
  if (SHEETS_NUMBER.test(text)) {
    return LONG_INTEGER.test(text) || changesAsNumber(text)
  }
  return (
    /^(?:true|false)$/i.test(text) ||
    NUMERIC_DATE.test(text) ||
    NAMED_MONTH_DATE.test(text) ||
    TIME.test(text) ||
    FORMATTED_NUMBER.test(text)
  )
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
