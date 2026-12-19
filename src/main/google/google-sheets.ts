/* eslint-disable max-lines -- Why: the head plus the read/write/append/upsert commands and their A1 and key matching share one schema and one cellsForInput classifier; splitting would spread each guard across files. */
// `orca sheets create|read|write|append|upsert`: cells by tab and A1 range. Values go in the way a
// person typing them would (numbers and dates understood), but text that would start a formula is
// kept as text unless formulas were asked for.
import { z } from 'zod'
import type {
  SheetsReadView,
  SheetsTab,
  SheetsWriteView
} from '../../shared/google/google-files-types'
import { columnLetters, columnNumber, quotedTab, splitA1 } from '../../shared/google/sheets-a1'
import { TOOL_OUTPUT_MAX_CHARS } from '../../shared/tool-output-limits'
import { GoogleToolError, parseGoogleJson, type GoogleApi } from './google-api-client'
import { requireDriveId } from './google-drive-files'
import { pickTab } from './google-sheets-tab'
import {
  createUpsertRowIndex,
  normalizeUpsertInputKey,
  type UpsertKey
} from './google-sheets-upsert-keys'

const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets'
// Room under the output cap for Orca's own lines around the table.
const READ_BUDGET_CHARS = TOOL_OUTPUT_MAX_CHARS - 2_000

export type Cell = string | number | boolean | null

const SpreadsheetSchema = z.object({
  spreadsheetId: z.string(),
  spreadsheetUrl: z.string().optional(),
  properties: z.object({ title: z.string() }),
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
    'spreadsheetId,spreadsheetUrl,properties.title,sheets.properties(sheetId,title,gridProperties(rowCount,columnCount))'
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

/** A number Sheets should keep numeric: optional sign, then digits with an optional fraction or a
 *  leading dot, and an optional exponent — e.g. 1, -2.5, +.5, 1., -1e3, -2.E-4. */
const NUMERIC_LITERAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/

/** The key a stored cell holds: a number cell is a number as well as its text. */
function storedUpsertKey(cell: Cell | undefined): UpsertKey {
  if (typeof cell === 'number') {
    return { number: cell, text: String(cell), label: String(cell) }
  }
  const text = asText(cell).trim()
  return { text, label: text }
}

/** The key an input cell will read back as: USER_ENTERED stores a numeric literal as a number,
 *  unless a leading apostrophe forces text. */
function inputUpsertKey(cell: Cell | undefined): UpsertKey {
  if (typeof cell === 'number') {
    return { number: cell, text: String(cell), label: String(cell) }
  }
  const raw = asText(cell)
  const text = normalizeUpsertInputKey(raw)
  if (raw.startsWith("'") || !NUMERIC_LITERAL.test(text)) {
    return { text, label: text }
  }
  return { number: Number(text), text, label: text }
}

/** Text that would start a formula stays text (a leading apostrophe), unless formulas are wanted. */
export function cellsForInput(values: Cell[][], formulas: boolean): Cell[][] {
  return values.map((row) =>
    row.map((cell) =>
      !formulas && typeof cell === 'string' && /^[=+\-@]/.test(cell) && !NUMERIC_LITERAL.test(cell)
        ? `'${cell}`
        : cell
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
  const values = cellsForInput(args.values, args.formulas === true)
  const answer = await api.send(
    'sheets',
    { method: 'PUT', url: url.toString(), json: { range, majorDimension: 'ROWS', values } },
    parseGoogleJson(UpdateSchema)
  )
  return written(api, sheet, `Wrote ${values.length} row${values.length === 1 ? '' : 's'}`, [
    answer.updatedRange ?? range
  ])
}

async function appendRows(api: GoogleApi, sheet: Spreadsheet, tab: string, values: Cell[][]) {
  const url = valuesUrl(sheet.spreadsheetId, `${quotedTab(tab)}!A1`, ':append')
  url.searchParams.set('valueInputOption', 'USER_ENTERED')
  url.searchParams.set('insertDataOption', 'INSERT_ROWS')
  const answer = await api.send(
    'sheets',
    { method: 'POST', url: url.toString(), json: { majorDimension: 'ROWS', values } },
    parseGoogleJson(z.object({ updates: UpdateSchema.optional() }))
  )
  return answer.updates?.updatedRange ?? quotedTab(tab)
}

export async function appendSheet(api: GoogleApi, args: ValuesWrite): Promise<SheetsWriteView> {
  const sheet = await getSpreadsheet(api, args.ref)
  const values = cellsForInput(args.values, args.formulas === true)
  const range = await appendRows(api, sheet, pickTab(sheet, args), values)
  return written(api, sheet, `Added ${values.length} row${values.length === 1 ? '' : 's'}`, [range])
}

/** Updates the row whose key column matches, else adds it. Not atomic: a concurrent edit can race. */
export async function upsertSheet(
  api: GoogleApi,
  args: ValuesWrite & { key: string }
): Promise<SheetsWriteView> {
  const sheet = await getSpreadsheet(api, args.ref)
  const tab = pickTab(sheet, args)
  // Unformatted: the key is matched against the value Sheets stored, so a number cell reads as a
  // number and a text cell as its exact text, not as the display a person sees.
  const currentUrl = valuesUrl(sheet.spreadsheetId, quotedTab(tab))
  currentUrl.searchParams.set('valueRenderOption', 'UNFORMATTED_VALUE')
  // A date cell's raw value is a serial number; its formatted string is what a person types as the key.
  currentUrl.searchParams.set('dateTimeRenderOption', 'FORMATTED_STRING')
  const current = await api.get('sheets', currentUrl.toString(), parseGoogleJson(ValuesSchema))
  const origin = splitA1(current.range)
  const header = (current.values[0] ?? []).map((cell) => asText(cell).trim())
  const keyIndex = keyColumn(header, args.key, origin.column)
  const formulas = args.formulas === true
  // A header row passed along with the data is not a row to add.
  const rows = args.values.filter((row, index) => !(index === 0 && sameRow(row, header)))
  const keys = rows.map((row) => inputUpsertKey(row[keyIndex]))
  const existing = createUpsertRowIndex(keys, args.key)
  let remaining = keys.length
  for (let i = 1; i < current.values.length && remaining > 0; i++) {
    const line = current.values[i] ?? []
    const stored = storedUpsertKey(line[keyIndex])
    // Preserve the first stored row when the sheet already has duplicate keys.
    if (existing.get(stored) === -1) {
      existing.set(stored, i)
      remaining--
    }
  }
  const updates: { range: string; values: Cell[][] }[] = []
  const additions: Cell[][] = []
  const targeted = new Set<number>()
  for (const [rowIndex, row] of rows.entries()) {
    const at = existing.get(keys[rowIndex]!) ?? -1
    if (at === -1) {
      additions.push(cellsForInput([row], formulas)[0]!)
      continue
    }
    if (targeted.has(at)) {
      throw new GoogleToolError(
        `Two input rows match the same existing row ${origin.row + at}. Nothing changed.`
      )
    }
    targeted.add(at)
    updates.push({
      range: `${quotedTab(tab)}!${columnLetters(origin.column)}${origin.row + at}`,
      values: [cellsForInput([row], formulas)[0]!]
    })
  }
  const ranges: string[] = []
  if (updates.length > 0) {
    await api.send(
      'sheets',
      {
        method: 'POST',
        url: `${SHEETS}/${encodeURIComponent(sheet.spreadsheetId)}/values:batchUpdate`,
        json: { valueInputOption: 'USER_ENTERED', data: updates }
      },
      parseGoogleJson(z.object({}).passthrough())
    )
    ranges.push(...updates.map((update) => update.range))
  }
  if (additions.length > 0) {
    ranges.push(await appendRows(api, sheet, tab, additions))
  }
  return written(api, sheet, `Updated ${updates.length}, added ${additions.length}`, ranges)
}

/** The key column by its header (ignoring case), or by letter when no header has that name. */
function keyColumn(header: string[], key: string, firstColumn: number): number {
  const byName = header.findIndex((name) => name.toLowerCase() === key.trim().toLowerCase())
  if (byName !== -1) {
    return byName
  }
  if (/^[A-Za-z]{1,3}$/.test(key.trim())) {
    const index = columnNumber(key.trim()) - firstColumn
    if (index >= 0) {
      return index
    }
  }
  throw new GoogleToolError(
    `No column "${key}". Use a header from row 1 (${header.filter(Boolean).join(', ') || 'none'}) or a column letter.`
  )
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
