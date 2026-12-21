import type { CsvTextDocument } from '../document/csv-text-document'
import { csvSelectionBounds, type CsvCellSelection } from '../grid/csv-cell-selection'
import { uiCollator } from '@/i18n/ui-intl-formatters'

const NUMERIC_COLLATION: Intl.CollatorOptions = { numeric: true }
export type CsvInspectionSort = { column: number; direction: 'ascending' | 'descending' }

export function csvInspectionRows(
  rows: readonly string[][],
  filter: string,
  sort: CsvInspectionSort | null,
  intlLocale?: string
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
    const direction = sort.direction === 'ascending' ? 1 : -1
    result.sort(
      (a, b) =>
        direction * collator.compare(rows[a]?.[sort.column] ?? '', rows[b]?.[sort.column] ?? '') ||
        a - b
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
  { document: before, inspectionRows: previous, locallyAppliedSource }: CsvInspectionView,
  { document: after, inspectionRows: next }: CsvInspectionView
): CsvCellSelection | null {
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
