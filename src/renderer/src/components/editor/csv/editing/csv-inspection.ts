import type { CsvTextDocument } from '@/lib/editor/csv/csv-text-document'
import { csvSelectionBounds, type CsvCellSelection } from '../grid/csv-cell-selection'
import { uiCollator } from '@/i18n/ui-intl-formatters'

const NUMERIC_COLLATION: Intl.CollatorOptions = { numeric: true }
const PLAIN_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i
// `$1,200.50`, `-$5`, `$-5`, `12%`. A leading 0 (`0,750`) means the comma is a decimal point.
const FORMATTED_NUMBER = /^([+-]?)([$€£¥]?)([+-]?)((?:[1-9]\d{0,2}(?:,\d{3})+|\d+)(?:\.\d+)?)(%?)$/
// Skips a second parse of text such as `Smith, John`.
const MAYBE_COMMA_NUMBER = /^[-+$€£¥\d.]*,[-+\d.,e%]*$/i
export type CsvInspectionSort = { column: number; direction: 'ascending' | 'descending' }

function csvNumber(cell: string): { value: number; unit: string } | null {
  if (PLAIN_NUMBER.test(cell)) {
    return { value: Number(cell), unit: '' }
  }
  const [, sign, currency, innerSign, digits, percent] = FORMATTED_NUMBER.exec(cell) ?? []
  return digits && !(sign && innerSign)
    ? {
        value: Number(`${sign}${innerSign}${digits.replaceAll(',', '')}`),
        unit: currency + percent
      }
    : null
}

/** `1.250,50` as `1,250.50`. */
function swapCsvSeparators(cell: string): string {
  return cell.replace(/[.,]/g, (mark) => (mark === ',' ? '.' : ','))
}

/** A numeric cell without rounding: `digits` shifted `scale` places right of the point. */
function exactAmount(cell: string): { digits: bigint; scale: number } {
  const [, whole = '', part = '', exponent = '0'] =
    /(\d*)\.?(\d*)(?:e([+-]?\d+))?$/i.exec(cell.replace(/[,%\s]/g, '')) ?? []
  const digits = BigInt(whole + part)
  // Doubles end near e±324; a larger exponent would only build a huge integer.
  const shift = Math.max(-400, Math.min(400, Number(exponent)))
  return { digits: /^[^\d.]*-/.test(cell) ? -digits : digits, scale: part.length - shift }
}

function compareExactly(a: string, b: string): number {
  if (a === b) {
    return 0
  }
  const [left, right] = [exactAmount(a), exactAmount(b)]
  const scale = Math.max(left.scale, right.scale)
  const x = left.digits * 10n ** BigInt(scale - left.scale)
  const y = right.digits * 10n ** BigInt(scale - right.scale)
  return x === y ? 0 : x < y ? -1 : 1
}

// Why: numeric collation compares digit runs, so 1.5 sorts before 1.25 and -5 before -10.
// Other cells with digits (versions, dates) keep the whole column in collation order.
function compareNumericColumn(
  rows: readonly string[][],
  column: number,
  collator: Intl.Collator,
  delimiter?: string
): ((a: number, b: number) => number) | null {
  const units = new Set<string>()
  const written = rows.map((row, index) => (index === 0 ? '' : (row[column] ?? '').trim()))
  // One cell that is a number only with a decimal comma (`1,25`) settles how the column is written.
  const parsed: ReturnType<typeof csvNumber>[] = []
  const decimalComma = written.some((cell, index) => {
    if (!MAYBE_COMMA_NUMBER.test(cell)) {
      return false
    }
    parsed[index] = csvNumber(cell)
    return !parsed[index] && csvNumber(swapCsvSeparators(cell))
  })
  const cells = decimalComma ? written.map(swapCsvSeparators) : written
  // In a file separated by semicolons, `1,500` alone could be 1500 or 1.5; `1,200.50` settles it.
  const mayBeDecimalComma =
    delimiter === ';' &&
    !decimalComma &&
    !written.some((cell, index) => /,\d{3}[.,]/.test(cell) && parsed[index])
  const values = cells.map((cell, index) => {
    const ambiguous = mayBeDecimalComma && cell.includes(',')
    const number = ambiguous
      ? null
      : !decimalComma && index in parsed
        ? parsed[index]
        : csvNumber(cell)
    if (number?.unit) {
      units.add(number.unit)
    }
    return number ? number.value : cell
  })
  if (
    // Amounts in different units don't compare by number.
    units.size > 1 ||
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

export function csvInspectionRows(
  rows: readonly string[][],
  filter: string,
  sort: CsvInspectionSort | null,
  intlLocale?: string,
  delimiter?: string
): number[] | null {
  if (!filter && !sort) {
    return null
  }
  const query = filter.toLocaleLowerCase()
  const result: number[] = []
  for (let row = 1; row < rows.length; row += 1) {
    if (!query || rows[row]!.some((cell) => cell.toLocaleLowerCase().includes(query))) {
      result.push(row)
    }
  }
  if (sort) {
    const collator = uiCollator(NUMERIC_COLLATION, intlLocale)
    const compareNumbers = compareNumericColumn(rows, sort.column, collator, delimiter)
    const direction = sort.direction === 'ascending' ? 1 : -1
    result.sort(
      (a, b) =>
        direction *
          (compareNumbers?.(a, b) ||
            collator.compare(rows[a]?.[sort.column] ?? '', rows[b]?.[sort.column] ?? '')) || a - b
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
  // A replacement can put a different record at the same source row.
  if (before.source !== after.source && after.source !== locallyAppliedSource) {
    return null
  }
  const { firstRow, lastRow, lastColumn } = csvSelectionBounds(selection)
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
  const source = csvSourceRow(firstRow, previous)
  if (source <= 0) {
    return source === 0 ? selection : null
  }
  const row = next ? next.indexOf(source) + 1 : source
  return row ? { anchor: { ...selection.anchor, row }, focus: { ...selection.focus, row } } : null
}
