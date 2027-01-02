// `orca sheets create|read|write|append|upsert`: cells by tab and A1 range. Values go in the way a
// person typing them would (numbers and dates understood), but text that would start a formula is
// kept as text unless formulas were asked for.
import { z } from 'zod'
import type { SheetsReadView, SheetsTab, SheetsWriteView } from '#shared/google/google-files-types'
import { columnLetters, quotedTab, splitA1 } from '#shared/google/sheets-a1'
import { TOOL_OUTPUT_MAX_CHARS } from '#shared/tool-output-limits'
import { GoogleToolError, parseGoogleJson, type GoogleApi } from '../google-api-client'
import { requireDriveId } from '../google-drive-files'
import { pickTab } from './google-sheets-tab'
import {
  createUpsertRowIndex,
  keyColumn,
  newKeyNeedsText,
  normalizeUpsertInputKey,
  SHEETS_NUMBER
} from './google-sheets-upsert-keys'

const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets'
// Room under the output cap for Orca's own lines around the table.
const READ_BUDGET_CHARS = TOOL_OUTPUT_MAX_CHARS - 2_000

export type Cell = string | number | boolean | null

const SpreadsheetSchema = z.object({
  spreadsheetId: z.string(),
  spreadsheetUrl: z.string().optional(),
  properties: z.object({ title: z.string(), locale: z.string().optional() }),
  sheets: z
    .array(
      z.object({
        properties: z.object({
          sheetId: z.number().optional(),
          title: z.string(),
          gridProperties: z
            .object({ rowCount: z.number().optional(), columnCount: z.number().optional() })
            .optional()
        })
      })
    )
    .default([])
})
type Spreadsheet = z.infer<typeof SpreadsheetSchema>
const ValuesSchema = z.object({
  range: z.string(),
  values: z.array(z.array(z.unknown())).default([])
})

const linkOf = (sheet: Spreadsheet) =>
  sheet.spreadsheetUrl ?? `https://docs.google.com/spreadsheets/d/${sheet.spreadsheetId}/edit`

export async function getSpreadsheet(api: GoogleApi, ref: string): Promise<Spreadsheet> {
  const id = requireDriveId(ref, 'spreadsheet')
  const url = new URL(`${SHEETS}/${encodeURIComponent(id)}`)
  url.searchParams.set(
    'fields',
    'spreadsheetId,spreadsheetUrl,properties(title,locale),sheets.properties(sheetId,title,gridProperties(rowCount,columnCount))'
  )
  const sheet = await api.find('sheets', url.toString(), parseGoogleJson(SpreadsheetSchema))
  if (!sheet) {
    throw new GoogleToolError(`No spreadsheet ${id} that ${api.email} can see.`)
  }
  return sheet
}

const tabsOf = (sheet: Spreadsheet): SheetsTab[] =>
  sheet.sheets.map(({ properties }) => ({
    title: properties.title,
    rows: properties.gridProperties?.rowCount ?? 0,
    columns: properties.gridProperties?.columnCount ?? 0
  }))

const valuesUrl = (id: string, range: string, suffix = '') =>
  new URL(`${SHEETS}/${encodeURIComponent(id)}/values/${encodeURIComponent(range)}${suffix}`)

const asText = (value: unknown) =>
  value === null || value === undefined
    ? ''
    : typeof value === 'string'
      ? value
      : JSON.stringify(value)

export async function createSheet(api: GoogleApi, title: string): Promise<SheetsWriteView> {
  const sheet = await api.send(
    'sheets',
    { method: 'POST', url: SHEETS, json: { properties: { title } } },
    parseGoogleJson(SpreadsheetSchema)
  )
  return {
    account: api.email,
    id: sheet.spreadsheetId,
    title: sheet.properties.title,
    link: linkOf(sheet),
    done: 'Created',
    ranges: []
  }
}

export async function readSheet(
  api: GoogleApi,
  args: { ref: string; tab?: string; range?: string }
): Promise<SheetsReadView> {
  const sheet = await getSpreadsheet(api, args.ref)
  const tab = pickTab(sheet, args)
  const answer = await api.get(
    'sheets',
    valuesUrl(
      sheet.spreadsheetId,
      args.range ? `${quotedTab(tab)}!${args.range}` : quotedTab(tab)
    ).toString(),
    parseGoogleJson(ValuesSchema)
  )
  const where = splitA1(answer.range)
  const rows = answer.values.map((row) => row.map(asText))
  // Whole rows only, until the answer's budget; the rest is named as the next range.
  let used = 0
  let kept = 0
  for (const row of rows) {
    used += row.reduce((sum, cell) => sum + cell.length + 3, 8)
    if (used > READ_BUDGET_CHARS && kept > 0) {
      break
    }
    kept++
  }
  const end = /:([A-Za-z]*)(\d*)$/.exec(where.cells)
  const nextRow = where.row + kept
  return {
    account: api.email,
    id: sheet.spreadsheetId,
    title: sheet.properties.title,
    link: linkOf(sheet),
    tabs: tabsOf(sheet),
    range: answer.range,
    values: rows.slice(0, kept),
    origin: { row: where.row, column: where.column },
    ...(kept < rows.length
      ? {
          nextRange: `${columnLetters(where.column)}${nextRow}:${end?.[1] || columnLetters(where.column + rows.reduce((max, row) => Math.max(max, row.length), 0) - 1)}${end?.[2] ?? ''}`
        }
      : {})
  }
}

/** Every tab as a table, for `orca drive read` of a spreadsheet. */
export async function readAllTabs(
  api: GoogleApi,
  ref: string
): Promise<{ title: string; tabs: { title: string; values: string[][]; range: string }[] }> {
  const sheet = await getSpreadsheet(api, ref)
  const url = new URL(`${SHEETS}/${encodeURIComponent(sheet.spreadsheetId)}/values:batchGet`)
  for (const entry of sheet.sheets) {
    url.searchParams.append('ranges', quotedTab(entry.properties.title))
  }
  const answer = await api.get(
    'sheets',
    url.toString(),
    parseGoogleJson(z.object({ valueRanges: z.array(ValuesSchema).default([]) }))
  )
  return {
    title: sheet.properties.title,
    tabs: answer.valueRanges.map((range, index) => ({
      title: sheet.sheets[index]?.properties.title ?? splitA1(range.range).tab ?? '',
      range: range.range,
      values: range.values.map((row) => row.map(asText))
    }))
  }
}

function needsFormulaEscape(cell: Cell | undefined, formulas: boolean): boolean {
  return !formulas && typeof cell === 'string' && /^[=+\-@]/.test(cell) && !SHEETS_NUMBER.test(cell)
}

/** Signed amounts a sheet in `locale` reads as numbers (`-$1,234.56`, `-12.5%`), or undefined if unsure. */
function signedAmounts(locale: string | undefined): RegExp | undefined {
  const tag = locale?.replace('_', '-')
  let format: Intl.NumberFormat
  try {
    format = new Intl.NumberFormat(tag)
  } catch {
    return undefined
  }
  // Intl silently substitutes another locale for one it does not know.
  if (format.resolvedOptions().locale !== tag) {
    return undefined
  }
  const parts = format.formatToParts(1234567.5)
  const separator = (type: 'group' | 'decimal') =>
    parts.find((part) => part.type === type)?.value ?? ''
  const group = separator('group')
  const decimal = separator('decimal')
  if (!/^[.,]$/.test(decimal)) {
    return undefined
  }
  // Space and apostrophe grouping has several spellings, so only ungrouped amounts are sure there.
  const grouped = /^[.,]$/.test(group) ? `[1-9]\\d{0,2}(?:[${group}]\\d{3})+` : undefined
  const fraction = `[${decimal}]\\d+`
  const amount = `(?:${grouped ? `${grouped}|` : ''}\\d+)(?:${fraction})?`
  // en_US is the one locale whose currency Google documents as `$`.
  const dollars = locale === 'en_US' ? `|-\\$${amount}` : ''
  // A grouped `+49.301.234.567` is more likely a phone number, so it stays text without a fraction.
  const plus = `\\+(?:${amount}%|\\d+(?:${fraction})?${grouped ? `|${grouped}${fraction}` : ''})`
  return new RegExp(`^(?:-${amount}%?|${plus}${dollars})$`)
}

/** Text that would start a formula stays text (a leading apostrophe), unless formulas are wanted. */
export function cellsForInput(values: Cell[][], formulas: boolean, amounts?: RegExp): Cell[][] {
  return values.map((row) =>
    row.map((cell) =>
      needsFormulaEscape(cell, formulas) && !amounts?.test(String(cell)) ? `'${cell}` : cell
    )
  )
}

type ValuesWrite = { ref: string; tab?: string; values: Cell[][]; formulas?: boolean }

const UpdateSchema = z.object({ updatedRange: z.string().optional() })

export async function writeSheet(
  api: GoogleApi,
  args: ValuesWrite & { range: string }
): Promise<SheetsWriteView> {
  const sheet = await getSpreadsheet(api, args.ref)
  const range = `${quotedTab(pickTab(sheet, args))}!${args.range}`
  const url = valuesUrl(sheet.spreadsheetId, range)
  url.searchParams.set('valueInputOption', 'USER_ENTERED')
  const amounts = signedAmounts(sheet.properties.locale)
  const values = cellsForInput(args.values, args.formulas === true, amounts)
  const answer = await api.send(
    'sheets',
    { method: 'PUT', url: url.toString(), json: { range, majorDimension: 'ROWS', values } },
    parseGoogleJson(UpdateSchema)
  )
  return written(api, sheet, `Wrote ${values.length} row${values.length === 1 ? '' : 's'}`, [
    answer.updatedRange ?? range
  ])
}

async function appendRows(
  api: GoogleApi,
  sheet: Spreadsheet,
  tab: string,
  values: Cell[][],
  input: 'USER_ENTERED' | 'RAW' = 'USER_ENTERED'
) {
  // Google appends to the last table the range touches; a bare tab name could pick one right of column A.
  const url = valuesUrl(sheet.spreadsheetId, `${quotedTab(tab)}!A:A`, ':append')
  url.searchParams.set('valueInputOption', input)
  url.searchParams.set('insertDataOption', 'INSERT_ROWS')
  const answer = await api.send(
    'sheets',
    { method: 'POST', url: url.toString(), json: { majorDimension: 'ROWS', values } },
    parseGoogleJson(z.object({ updates: UpdateSchema.optional() }))
  )
  return answer.updates?.updatedRange
}

type RangeUpdate = { range: string; values: Cell[][] }

async function updateRanges(api: GoogleApi, sheet: Spreadsheet, data: RangeUpdate[]) {
  await api.send(
    'sheets',
    {
      method: 'POST',
      url: `${SHEETS}/${encodeURIComponent(sheet.spreadsheetId)}/values:batchUpdate`,
      json: { valueInputOption: 'USER_ENTERED', data }
    },
    parseGoogleJson(z.object({}).passthrough())
  )
  return data.map((update) => update.range)
}

export async function appendSheet(api: GoogleApi, args: ValuesWrite): Promise<SheetsWriteView> {
  const sheet = await getSpreadsheet(api, args.ref)
  const amounts = signedAmounts(sheet.properties.locale)
  const values = cellsForInput(args.values, args.formulas === true, amounts)
  const tab = pickTab(sheet, args)
  const range = (await appendRows(api, sheet, tab, values)) ?? quotedTab(tab)
  return written(api, sheet, `Added ${values.length} row${values.length === 1 ? '' : 's'}`, [range])
}

/**
 * Updates the row whose key column matches, else adds it. Not atomic: a concurrent edit can race.
 * A matched key cell is never written, so a key formula stays and must not depend on updated cells.
 */
export async function upsertSheet(
  api: GoogleApi,
  args: ValuesWrite & { key: string }
): Promise<SheetsWriteView> {
  const sheet = await getSpreadsheet(api, args.ref)
  const tab = pickTab(sheet, args)
  const current = await api.get(
    'sheets',
    valuesUrl(sheet.spreadsheetId, quotedTab(tab)).toString(),
    parseGoogleJson(ValuesSchema)
  )
  const origin = splitA1(current.range)
  const header = current.values[0]?.map((cell) => asText(cell).trim()) ?? []
  const keyIndex = keyColumn(header, args.key, origin.column)
  // Keys match the stored text; the formula escape applies only to what gets written.
  const formulas = args.formulas === true
  const amounts = signedAmounts(sheet.properties.locale)
  // A header row passed along with the data is not a row to add.
  const rows = args.values.filter((row, index) => !(index === 0 && sameRow(row, header)))
  const keys = rows.map((row) => normalizeUpsertInputKey(asText(row[keyIndex])))
  const existing = createUpsertRowIndex(keys, args.key)
  for (let i = 1; i < current.values.length; i++) {
    const key = asText(current.values[i][keyIndex]).trim()
    const previous = existing.get(key)
    if (previous === undefined) {
      continue
    }
    if (previous !== -1) {
      throw new GoogleToolError(
        `Existing key ${JSON.stringify(key)} matches rows ${origin.row + previous}, ${origin.row + i}. Make that key unique in the sheet; nothing changed.`
      )
    }
    existing.set(key, i)
  }
  // A key given by letter may mean a sheet without a header, so row 1 can hold a record.
  const firstKey = header[keyIndex] ?? ''
  const headerPassed = rows.length < args.values.length
  if (
    !headerPassed &&
    firstKey.toLowerCase() !== args.key.trim().toLowerCase() &&
    existing.get(firstKey) === -1
  ) {
    existing.set(firstKey, 0)
  }
  const updates: RangeUpdate[] = []
  const additions: Cell[][] = []
  const newKeyRows: Cell[][] = []
  let keepsKeyText = false
  for (const [rowIndex, row] of rows.entries()) {
    const at = existing.get(keys[rowIndex]) ?? -1
    if (at === -1) {
      const needsText =
        newKeyNeedsText(row[keyIndex]) || needsFormulaEscape(row[keyIndex], formulas)
      keepsKeyText ||= needsText
      additions.push(needsText ? row.with(keyIndex, null) : row)
      newKeyRows.push(
        row.map((cell, column) => (column === keyIndex ? keys[rowIndex] : (cell ?? '')))
      )
      continue
    }
    // Sheets skips null: writing the matched key again could turn a stored text ID into a number.
    updates.push({
      range: `${quotedTab(tab)}!${columnLetters(origin.column)}${origin.row + at}`,
      values: cellsForInput([row.with(keyIndex, null)], formulas, amounts)
    })
  }
  const ranges: string[] = []
  // Matched rows go first: an append can insert above rows that sit below a blank one.
  if (updates.length > 0) {
    ranges.push(...(await updateRanges(api, sheet, updates)))
  }
  if (additions.length > 0) {
    const newRows = cellsForInput(additions, formulas, amounts)
    // RAW keeps the keys as text in every column format; an apostrophe could show in a Plain text one.
    const added = keepsKeyText
      ? await appendRows(api, sheet, tab, newKeyRows, 'RAW')
      : await appendRows(api, sheet, tab, newRows)
    if (keepsKeyText) {
      if (!added) {
        throw new GoogleToolError('Google answered in a shape Orca does not understand.')
      }
      const { row, column } = splitA1(added)
      const range = `${quotedTab(tab)}!${columnLetters(column)}${row}`
      await updateRanges(api, sheet, [{ range, values: newRows }])
    }
    ranges.push(added ?? quotedTab(tab))
  }
  return written(api, sheet, `Updated ${updates.length}, added ${additions.length}`, ranges)
}

const sameRow = (row: Cell[], header: string[]) =>
  header.length > 0 &&
  row.length === header.length &&
  row.every((cell, i) => asText(cell).trim() === header[i])

function written(
  api: GoogleApi,
  sheet: Spreadsheet,
  done: string,
  ranges: string[]
): SheetsWriteView {
  return {
    account: api.email,
    id: sheet.spreadsheetId,
    title: sheet.properties.title,
    link: linkOf(sheet),
    done,
    ranges
  }
}
