import type { CsvTableMutation, CsvTextDocument } from '@/lib/editor/csv/csv-text-document'
import { csvSelectionBounds, type CsvCellSelection } from '../grid/csv-cell-selection'
import { uiCollator } from '@/i18n/ui-intl-formatters'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '#shared/quick-open/quick-open-path-search'

const NUMERIC_COLLATION: Intl.CollatorOptions = { numeric: true }
const PLAIN_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i
// `1,200.50` or `1,25,000.50`. A leading 0 (`0,750`) means the comma is a decimal point.
const GROUPED_NUMBER = /^[+-]?(?:[1-9]\d{0,2}(?:,\d{3})+|[1-9]\d?(?:,\d{2})+,\d{3}|\d+)(?:\.\d+)?$/
// Amounts that sorted by value before units could also follow: `-$5`, `12%`.
const FORMATTED_NUMBER = /^[-+−－]?[$€£¥]?[-+−－]?[\d.,]+%?$/
// How spreadsheets write amounts: `-$5`, `$-5`, `1 250,50 €`, `(75.00)`, `12 %`, `EUR 9`, `$  5.00`.
const UNIT = String.raw`[\p{Sc}%]|zł|kr|kr\.|Kč|AUD|BRL|CAD|CHF|CNY|CN¥|CZK|DKK|EUR|GBP|HKD|JPY|NOK|NZD|PLN|SEK|USD|(?:R|US|CA|A|AU|NZ|HK)\$`
const SPACE = '[ \\u00a0\\u2009\\u202f]'
const GROUPED_DIGITS = String.raw`\d{1,3}(?:(?:${SPACE}\d{3})+|(?:'\d{3})+|(?:’\d{3})+)(?:[.,]\d+)?`
const AMOUNT = new RegExp(
  String.raw`^(\()?([-+−－]?)${SPACE}*(?:(${UNIT})${SPACE}*)?(\()?([-+−－]?)(${GROUPED_DIGITS}|[\d.,]*\d)${SPACE}*(${UNIT})?(\))?$`,
  'u'
)
// Skips a second parse of text such as `Smith, John`.
const MAYBE_COMMA_NUMBER = /^[-+$€£¥\d.]*,[-+\d.,e%]*$/i
export type CsvInspectionSort = {
  column: number
  direction: 'ascending' | 'descending'
  sortedBy?: CsvSortMarks
}

/** For each edited file row, the text it was sorted by: an edit must not move its row away.
 *  Another source or delimiter can put other records in the same rows. */
type CsvSortMarks = {
  source: string
  delimiter: string
  texts: readonly (string | undefined)[]
}

/** The number in an amount without its unit, spaces or parentheses; other text comes back as it is. */
function csvAmount(cell: string): {
  text: string
  unit: string
  bracketed?: boolean
  groupedDecimalPoint?: boolean
} {
  // Skips the slower AMOUNT pattern for ordinary numbers.
  if (/^-?\d+(?:\.\d+)?$/.test(cell)) {
    return { text: cell, unit: '' }
  }
  // Scientific notation bypasses AMOUNT. Normalize both signs before decimal separator detection.
  if (/[eE][-+−－]?\d+$/.test(cell)) {
    return { text: cell.replace(/[−－]/g, '-'), unit: '' }
  }
  const [match, open, sign, before = '', innerOpen, innerSign, digits, after = '', close] =
    AMOUNT.exec(cell) ?? []
  const signs = [open, sign, innerOpen, innerSign].filter(Boolean)
  if (
    !match ||
    !digits ||
    signs.length > 1 ||
    (before && after) ||
    !!(open || innerOpen) !== !!close
  ) {
    return { text: cell, unit: '' }
  }
  const negative = signs.length > 0 && signs[0] !== '+'
  return {
    text: `${negative ? '-' : ''}${digits.replace(/[\s'’]/g, '')}`,
    unit: before + after,
    bracketed: !!close,
    groupedDecimalPoint: /['’]\d{3}\./.test(digits)
  }
}

function csvNumber(text: string): number | null {
  return PLAIN_NUMBER.test(text) || GROUPED_NUMBER.test(text)
    ? Number(text.replaceAll(',', ''))
    : null
}

/** `1.250,50` as `1,250.50`. */
function swapCsvSeparators(cell: string): string {
  return cell.replace(/[.,]/g, (mark) => (mark === ',' ? '.' : ','))
}

// Count places before the decimal point without expanding a potentially huge power of ten.
function exactAmount(cell: string): { sign: number; digits: string; point: bigint } {
  const [, whole = '', part = '', exponent = '0'] =
    /^[+-]?(\d*)\.?(\d*)(?:e([+-]?\d+))?$/i.exec(cell.replaceAll(',', '')) ?? []
  const digits = (whole + part).replace(/^0+/, '')
  const sign = digits === '' ? 0 : cell.startsWith('-') ? -1 : 1
  return { sign, digits, point: BigInt(exponent) + BigInt(digits.length - part.length) }
}

function compareExactly(a: string, b: string): number {
  if (a === b) {
    return 0
  }
  const left = exactAmount(a)
  const right = exactAmount(b)
  if (left.sign !== right.sign || left.sign === 0) {
    return left.sign - right.sign
  }
  if (left.point !== right.point) {
    return left.point < right.point ? -left.sign : left.sign
  }
  const width = Math.max(left.digits.length, right.digits.length)
  const x = left.digits.padEnd(width, '0')
  const y = right.digits.padEnd(width, '0')
  return x === y ? 0 : x < y ? -left.sign : left.sign
}

// RTL number formats add direction marks around signs and units. Never join digits across a mark.
function amountInput(text: string): string {
  if (!/[\u061c\u200e\u200f]/.test(text)) {
    return text.trim()
  }
  return text.replace(/[\s\u061c\u200e\u200f]+/g, (gap: string, start: number) => {
    const before = text[start - 1]
    const after = text[start + gap.length]
    if (before === undefined || after === undefined) {
      return ''
    }
    return /\d/.test(before) && /\d/.test(after) ? gap : gap.replace(/[\u061c\u200e\u200f]/g, '')
  })
}

// Why: numeric collation compares digit runs, so 1.5 sorts before 1.25 and -5 before -10.
// Other cells with digits (versions, dates) keep the whole column in collation order.
function compareNumericColumn(
  texts: readonly string[],
  collator: Intl.Collator,
  delimiter?: string
): ((a: number, b: number) => number) | null {
  const units = new Set<string>()
  const amounts = texts.map((text, index) => csvAmount(index === 0 ? '' : amountInput(text)))
  const written = amounts.map(({ text }) => text)
  // One cell that is a number only with a decimal comma (`1,25`) settles how the column is written.
  const parsed: ReturnType<typeof csvNumber>[] = []
  const decimalComma = written.some((cell, index) => {
    if (!MAYBE_COMMA_NUMBER.test(cell)) {
      return false
    }
    parsed[index] = csvNumber(cell)
    return parsed[index] === null && csvNumber(swapCsvSeparators(cell)) !== null
  })
  const cells = decimalComma ? written.map(swapCsvSeparators) : written
  // In a file separated by semicolons, `1,500` alone could be 1500 or 1.5; `1,200.50` settles it.
  const mayBeDecimalComma =
    delimiter === ';' &&
    !decimalComma &&
    !written.some((cell, index) => /,\d{2,3}[.,]/.test(cell) && parsed[index])
  // Beside `(961)` or `99 €`, `2.050` may be 2050 or 2.05 until a cell such as `5.25` settles it.
  const unclearPoint =
    !decimalComma &&
    amounts.some(
      ({ bracketed, unit }, index) =>
        bracketed || (unit && !FORMATTED_NUMBER.test(amountInput(texts[index]!)))
    ) &&
    written.some((cell) => /^-?[1-9]\d{0,2}\.\d{3}$/.test(cell)) &&
    !amounts.some(
      ({ text, groupedDecimalPoint }) =>
        groupedDecimalPoint || /,\d{3}\.|^-?0?\.\d|^-?0\.|^-?\d+\.(?:\d{1,2}|\d{4,})$/.test(text)
    )
  const values = cells.map((cell, index) => {
    const ambiguous = mayBeDecimalComma && cell.includes(',')
    const number = ambiguous
      ? null
      : !decimalComma && index in parsed
        ? parsed[index]
        : csvNumber(cell)
    const unit = amounts[index]!.unit
    if (number !== null && number !== undefined && unit) {
      units.add(unit)
    }
    return number ?? cell
  })
  if (
    // Amounts in different units don't compare by number.
    units.size > 1 ||
    unclearPoint ||
    // `(5)` is a negative amount only beside others; a column of nothing else holds notes or labels.
    !amounts.some(({ text, bracketed }) => /\d/.test(text) && !bracketed) ||
    !values.some((value) => typeof value === 'number') ||
    values.some((value) => typeof value === 'string' && /\d/.test(value))
  ) {
    return null
  }
  // Text stays on its collation side of the numbers: blanks and dashes before, N/A after.
  const ranks = values.map((value) =>
    typeof value === 'number' ? 1 : collator.compare(value, '0') < 0 ? 0 : 2
  )
  return (a, b) => {
    const left = values[a]!
    const right = values[b]!
    if (typeof left === 'number' && typeof right === 'number') {
      if (left !== right) {
        return left < right ? -1 : 1
      }
      // Long amounts can share a double.
      return compareExactly(cells[a]!, cells[b]!)
    }
    return ranks[a]! - ranks[b]!
  }
}

/** One mark for each file row: edited or added rows stay in view until the filter changes. */
export type CsvKeptRows = {
  source: string
  delimiter: string
  rows: readonly boolean[]
}

/** Rows are file rows: for an insert where they end up, for a delete where they were. */
type CsvRowEdit = { kind: 'edit' | 'insert' | 'delete'; rows: readonly number[] }
export type CsvRowChange = CsvRowEdit | { kind: 'columns' }

export function csvRowChange(mutation: CsvTableMutation): CsvRowChange {
  if (mutation.kind === 'cells') {
    return { kind: 'edit', rows: [...new Set(mutation.edits.map(({ row }) => row))] }
  }
  if (mutation.kind === 'insert-rows') {
    return { kind: 'insert', rows: mutation.rows.map((_, index) => mutation.at + index) }
  }
  if (mutation.kind === 'delete-rows') {
    return { kind: 'delete', rows: mutation.rows }
  }
  return { kind: 'columns' }
}

export function undoneCsvRowChange(change: CsvRowChange): CsvRowChange {
  if (change.kind === 'insert' || change.kind === 'delete') {
    return { kind: change.kind === 'insert' ? 'delete' : 'insert', rows: change.rows }
  }
  return change
}

/** Moves one mark for each file row along with the rows. Marks of another length are out of date,
 *  such as after another program changed the file. */
function moveCsvRowMarks<Mark>(
  previous: readonly Mark[],
  rowCount: number,
  { kind, rows }: CsvRowEdit,
  marks: { none: Mark; added: Mark; edited: (row: number, mark: Mark) => Mark }
): Mark[] {
  const moved =
    previous.length === rowCount
      ? [...previous]
      : Array.from({ length: rowCount }, () => marks.none)
  if (kind === 'edit') {
    for (const row of rows) {
      moved[row] = marks.edited(row, moved[row]!)
    }
    return moved
  }
  const changed = new Set(rows)
  if (kind === 'delete') {
    return moved.filter((_, row) => !changed.has(row))
  }
  let from = 0
  return Array.from({ length: rowCount + changed.size }, (_, row) =>
    changed.has(row) ? marks.added : moved[from++]!
  )
}

const EMPTY_KEPT_ROWS: readonly boolean[] = []

function csvKeptRowMarks(
  kept: CsvKeptRows | undefined,
  source: string | undefined,
  delimiter: string | undefined
): readonly boolean[] {
  return kept && kept.source === source && kept.delimiter === delimiter
    ? kept.rows
    : EMPTY_KEPT_ROWS
}

export function keepCsvRows(
  previous: CsvKeptRows | undefined,
  { rows, source, delimiter }: Pick<CsvTextDocument, 'rows' | 'source' | 'delimiter'>,
  change: CsvRowChange,
  changedSource: string
): CsvKeptRows {
  const marks = csvKeptRowMarks(previous, source, delimiter)
  if (change.kind === 'columns') {
    return { source: changedSource, delimiter, rows: marks }
  }
  const moved = moveCsvRowMarks(marks, rows.length, change, {
    none: false,
    added: true,
    edited: () => true
  })
  return { source: changedSource, delimiter, rows: moved }
}

function csvSortTexts(
  { sortedBy }: CsvInspectionSort,
  source: string | undefined,
  delimiter: string | undefined
): CsvSortMarks['texts'] {
  return sortedBy && sortedBy.source === source && sortedBy.delimiter === delimiter
    ? sortedBy.texts
    : []
}

/** The same sort, with the changed rows in the place they had. */
export function keepCsvSortOrder(
  sort: CsvInspectionSort,
  { rows, source, delimiter }: Pick<CsvTextDocument, 'rows' | 'source' | 'delimiter'>,
  change: CsvRowEdit,
  changedSource: string
): CsvInspectionSort {
  const texts = moveCsvRowMarks<string | undefined>(
    csvSortTexts(sort, source, delimiter),
    rows.length,
    change,
    {
      none: undefined,
      added: undefined,
      edited: (row, text) => text ?? rows[row]?.[sort.column] ?? ''
    }
  )
  return { ...sort, sortedBy: { source: changedSource, delimiter, texts } }
}

export function csvInspectionRows(
  rows: readonly string[][],
  filter: string,
  sort: CsvInspectionSort | null,
  intlLocale?: string,
  delimiter?: string,
  kept?: CsvKeptRows,
  source?: string
): number[] | null {
  if (!filter && !sort) {
    return null
  }
  const query = filter && toComposedSearchQuery(foldSearchText(filter))
  const marks = csvKeptRowMarks(kept, source, delimiter)
  const result: number[] = []
  for (let row = 1; row < rows.length; row += 1) {
    if (
      !query ||
      (marks.length === rows.length && marks[row]) ||
      rows[row]!.some((cell) => includesComposedSearchText(foldSearchText(cell), query))
    ) {
      result.push(row)
    }
  }
  if (sort) {
    const collator = uiCollator(NUMERIC_COLLATION, intlLocale)
    const sortedBy = csvSortTexts(sort, source, delimiter)
    const texts = rows.map((row, index) => sortedBy[index] ?? row[sort.column] ?? '')
    const compareNumbers = compareNumericColumn(texts, collator, delimiter)
    const direction = sort.direction === 'ascending' ? 1 : -1
    result.sort(
      (a, b) =>
        direction * (compareNumbers?.(a, b) || collator.compare(texts[a]!, texts[b]!)) || a - b
    )
  }
  return result
}

export function csvSourceRow(viewRow: number, inspectionRows: readonly number[] | null): number {
  return viewRow === 0 ? 0 : inspectionRows ? (inspectionRows[viewRow - 1] ?? -1) : viewRow
}

export type CsvInspectionView = {
  document: CsvTextDocument | null
  inspectionRows: readonly number[] | null
  locallyAppliedSource?: string
  /** Where an undone or redone edit was made, in file rows. */
  restoredSelection?: CsvCellSelection | null
}

function sameCells(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  return !!a && a.length === b?.length && a.every((value, column) => value === b[column])
}

/** The row of a record after another program changed the file; -1 when that is not certain. */
function rowOfSameCsvRecord(
  before: CsvTextDocument,
  after: CsvTextDocument,
  index: number
): number {
  const record = before.rows[index]
  // Under another header the same cells can mean other fields.
  if (!sameCells(before.rows[0], after.rows[0])) {
    return -1
  }
  if (sameCells(record, after.rows[index])) {
    return index
  }
  const [only, second] = after.rows.flatMap((row, at) => (at && sameCells(row, record) ? [at] : []))
  const wasOnly = before.rows.every(
    (row, at) => at === 0 || at === index || !sameCells(row, record)
  )
  return only !== undefined && second === undefined && wasOnly ? only : -1
}

/** Where an open cell's row is now; -1 when more than one row or column could be meant. */
export function csvRowOfOpenCell(
  before: CsvTextDocument,
  after: CsvTextDocument,
  row: number,
  column: number
): number {
  if (before.delimiter !== after.delimiter) {
    return -1
  }
  if (before.source === after.source) {
    return row
  }
  const header = before.rows[0] ?? []
  if (header.filter((label) => label === header[column]).length !== 1) {
    return -1
  }
  const now = rowOfSameCsvRecord(before, after, row)
  const isOnly = ({ rows }: CsvTextDocument): boolean =>
    rows.filter((cells, at) => at > 0 && sameCells(cells, before.rows[row])).length === 1
  return now <= 0 || (isOnly(before) && isOnly(after)) ? now : -1
}

/** Changing the delimiter can split a quoted multiline record or merge fields. */
function sameCsvRecord(before: CsvTextDocument, after: CsvTextDocument, index: number): boolean {
  const cells = before.rows[index]
  const parsed = after.rows[index]
  return (
    !!cells &&
    !!parsed &&
    before.starts[index] === after.starts[index] &&
    before.ends[index] === after.ends[index] &&
    cells.length === parsed.length &&
    cells.every((value, column) => parsed[column] === value)
  )
}

/** Keep a selected record attached to its source row as the view changes. */
export function remapCsvInspectionSelection(
  selection: CsvCellSelection | null,
  view: CsvInspectionView,
  { document: after, inspectionRows: next }: CsvInspectionView
): CsvCellSelection | null {
  const { document: before, inspectionRows: previous, locallyAppliedSource } = view
  if (view.restoredSelection && after?.source === locallyAppliedSource) {
    return remapCsvInspectionSelection(
      view.restoredSelection,
      { document: after, inspectionRows: null },
      { document: after, inspectionRows: next }
    )
  }
  if (!selection || !before || !after) {
    return null
  }
  const { firstRow, lastRow, lastColumn } = csvSelectionBounds(selection)
  if (before.source !== after.source && after.source !== locallyAppliedSource) {
    // A replacement can put a different record at the same source row.
    return firstRow === lastRow && lastColumn < after.columnCount
      ? selectCsvSourceRow(
          selection,
          rowOfSameCsvRecord(before, after, csvSourceRow(firstRow, previous)),
          next
        )
      : null
  }
  if (before.delimiter !== after.delimiter) {
    if (before.source !== after.source || lastColumn >= after.columnCount) {
      return null
    }
    for (let row = firstRow; row <= lastRow; row++) {
      if (!sameCsvRecord(before, after, csvSourceRow(row, previous))) {
        return null
      }
    }
  }
  if (previous === next) {
    return selection
  }
  if (firstRow !== lastRow) {
    // A rectangular range may now contain other records. Never edit them by accident.
    for (let row = firstRow; row <= lastRow; row++) {
      if (csvSourceRow(row, previous) !== csvSourceRow(row, next)) {
        return null
      }
    }
    return selection
  }
  return selectCsvSourceRow(selection, csvSourceRow(firstRow, previous), next)
}

/** The view row that shows a source row; -1 when it is not in view. */
export function csvViewRow(source: number, inspectionRows: readonly number[] | null): number {
  // The header is the first row of every view.
  return source > 0 && inspectionRows ? inspectionRows.indexOf(source) + 1 || -1 : source
}

/** The same cells in the view row that shows a source row; null when it is not in view. */
function selectCsvSourceRow(
  selection: CsvCellSelection,
  source: number,
  inspectionRows: readonly number[] | null
): CsvCellSelection | null {
  const row = csvViewRow(source, inspectionRows)
  return row < 0
    ? null
    : { anchor: { ...selection.anchor, row }, focus: { ...selection.focus, row } }
}
