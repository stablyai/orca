import type { PanelRows } from './panels-protocol'

export type TableSort = { column: string; direction: 'asc' | 'desc' }

const order = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

/** Script output as Table props: searched, sorted, and never with an empty label. */
export function panelTable(table: PanelRows, query: string, sort: TableSort | null) {
  const count = Math.max(1, table.columns.length, ...table.rows.map((row) => row.cells.length))
  const columns = Array.from({ length: count }, (_, index) => ({
    key: `c${index}`,
    label: table.columns[index]?.trim() || `Column ${index + 1}`,
    sortable: true
  }))
  const needle = query.trim().toLowerCase()
  const found = needle
    ? table.rows.filter((row) =>
        [row.key, ...row.cells].some((value) => value.toLowerCase().includes(needle))
      )
    : [...table.rows]
  if (sort) {
    const index = Number(sort.column.slice(1))
    const sign = sort.direction === 'asc' ? 1 : -1
    found.sort((a, b) => sign * order.compare(a.cells[index] ?? '', b.cells[index] ?? ''))
  }
  const rows = found.map((row, position) => ({
    // Script keys may be longer than a Table key can be.
    key: String(position),
    tone: row.tone,
    cells: Object.fromEntries(columns.map((column, index) => [column.key, row.cells[index] ?? '']))
  }))
  return { columns, rows, keys: found.map((row) => row.key) }
}
