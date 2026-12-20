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

type CsvInspectionView = {
  document: CsvTextDocument | null
  inspectionRows: readonly number[] | null
}

/** Cell values alone decide a reload; byte offsets shift with unrelated text. */
function sameCsvCells(before: CsvTextDocument, after: CsvTextDocument, index: number): boolean {
  const cells = before.rows[index]
  const parsed = after.rows[index]
  return (
    !!cells &&
    !!parsed &&
    cells.length === parsed.length &&
    cells.every((value, column) => parsed[column] === value)
  )
}

/** Changing the delimiter can split a quoted multiline record or merge fields. */
function sameCsvRecord(before: CsvTextDocument, after: CsvTextDocument, index: number): boolean {
  return (
    !!before.rows[index] &&
    !!after.rows[index] &&
    before.starts[index] === after.starts[index] &&
    before.ends[index] === after.ends[index] &&
    sameCsvCells(before, after, index)
  )
}

/** Whether a replacement re-parsed to the exact same records, modulo line endings. */
function sameCsvRows(before: CsvTextDocument, after: CsvTextDocument): boolean {
  return (
    before.rows.length === after.rows.length &&
    before.rows.every((_, index) => sameCsvCells(before, after, index))
  )
}

/** Sources this editor committed itself, so its own replacements stay apart from reloads. */
const EMPTY_COMMITTED_SOURCES: ReadonlySet<string> = new Set()

/** Keep a selected record attached to its source row as the view changes. */
export function remapCsvInspectionSelection(
  selection: CsvCellSelection | null,
  { document: before, inspectionRows: previous }: CsvInspectionView,
  { document: after, inspectionRows: next }: CsvInspectionView,
  committed: ReadonlySet<string> = EMPTY_COMMITTED_SOURCES
): CsvCellSelection | null {
  if (!selection) {
    return null
  }
  const { firstRow, lastRow, lastColumn } = csvSelectionBounds(selection)
  if (before?.delimiter !== after?.delimiter) {
    if (!before || !after || before.source !== after.source || lastColumn >= after.columnCount) {
      return null
    }
    for (let row = firstRow; row <= lastRow; row++) {
      if (!sameCsvRecord(before, after, csvSourceRow(row, previous))) {
        return null
      }
    }
  } else if (
    before &&
    after &&
    before !== after &&
    !committed.has(after.source) &&
    !sameCsvRows(before, after)
  ) {
    // The document was replaced without a delimiter change: reloaded from disk, or this is a
    // commit landing here. A commit keeps its selection (main behavior); a reload keeps it
    // only while its rows are still the records the user picked.
    if (lastColumn >= after.columnCount) {
      return null
    }
    for (let row = firstRow; row <= lastRow; row++) {
      const source = csvSourceRow(row, previous)
      if (source === 0) {
        continue
      }
      if (source <= 0 || !sameCsvCells(before, after, source)) {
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
