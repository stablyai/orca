import { uiCollator } from '@/i18n/ui-intl-formatters'
import type { CsvCellSelection } from '../grid/csv-cell-selection'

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

/** Keeps a view-row selection on the same source rows when the visible order changes (e.g. an edit re-sorts). */
export function remapCsvSelectionRows(
  selection: CsvCellSelection | null,
  from: readonly number[] | null,
  to: readonly number[] | null
): CsvCellSelection | null {
  if (!selection || from === to) {
    return selection
  }
  const { anchor, focus } = selection
  const header = {
    anchor: { row: 0, column: anchor.column },
    focus: { row: 0, column: focus.column }
  }
  const first = Math.min(anchor.row, focus.row)
  const last = Math.max(anchor.row, focus.row)
  const viewRowOf = new Map((to ?? []).map((source, index) => [source, index + 1]))
  let nextFirst = Infinity
  let nextLast = -Infinity
  for (let row = first; row <= last; row += 1) {
    const source = csvSourceRow(row, from)
    const next = row === 0 ? 0 : to ? viewRowOf.get(source) : source
    if (next === undefined || source < 0) {
      return header
    }
    nextFirst = Math.min(nextFirst, next)
    nextLast = Math.max(nextLast, next)
  }
  // A range survives only if its rows stay together; otherwise it would cover rows the user never picked.
  if (nextLast - nextFirst !== last - first) {
    return header
  }
  if (nextFirst === first) {
    return selection
  }
  const shift = nextFirst - first
  return {
    anchor: { ...anchor, row: anchor.row + shift },
    focus: { ...focus, row: focus.row + shift }
  }
}
