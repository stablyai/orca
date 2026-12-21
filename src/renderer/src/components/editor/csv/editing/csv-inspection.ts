import type { CsvCellSelection } from '../grid/csv-cell-selection'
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

/** Keep a selected record attached to its source row as the view changes. */
export function remapCsvInspectionSelection(
  selection: CsvCellSelection | null,
  previous: readonly number[] | null,
  next: readonly number[] | null
): CsvCellSelection | null {
  if (!selection || previous === next) {
    return selection
  }
  const { anchor, focus } = selection
  if (anchor.row !== focus.row) {
    // A rectangular range may now contain other records. Never edit them by accident.
    const end = Math.max(anchor.row, focus.row)
    for (let row = Math.min(anchor.row, focus.row); row <= end; row++) {
      if (csvSourceRow(row, previous) !== csvSourceRow(row, next)) {
        return null
      }
    }
    return selection
  }
  const source = csvSourceRow(anchor.row, previous)
  if (source <= 0) {
    return source === 0 ? selection : null
  }
  const row = next ? next.indexOf(source) + 1 : source
  return row ? { anchor: { ...anchor, row }, focus: { ...focus, row } } : null
}
