import { uiCollator } from '@/i18n/ui-intl-formatters'

const NUMERIC_COLLATION: Intl.CollatorOptions = { numeric: true }
const PLAIN_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i
export type CsvInspectionSort = { column: number; direction: 'ascending' | 'descending' }

// Why: numeric collation compares digit runs, so 1.5 sorts before 1.25 and -5 before -10.
// Other cells with digits (versions, dates) keep the whole column in collation order.
function compareNumericColumn(
  rows: readonly string[][],
  column: number
): ((a: number, b: number) => number) | null {
  const values = rows.map((row, index) => {
    const cell = index === 0 ? '' : (row[column] ?? '').trim()
    return PLAIN_NUMBER.test(cell) ? Number(cell) : cell
  })
  if (values.some((value) => typeof value === 'string' && /\d/.test(value))) {
    return null
  }
  // Blanks, then numbers, then text such as N/A.
  const rank = (value: string | number): number =>
    value === '' ? 0 : typeof value === 'number' ? 1 : 2
  return (a, b) => {
    const left = values[a]!
    const right = values[b]!
    if (typeof left === 'number' && typeof right === 'number') {
      return left < right ? -1 : left > right ? 1 : 0
    }
    return rank(left) - rank(right)
  }
}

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
    const compareNumbers = compareNumericColumn(rows, sort.column)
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
