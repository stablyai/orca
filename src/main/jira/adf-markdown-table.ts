import { adfChildren, adfPositiveInteger, adfRecord, type AdfRecord } from './adf-nodes'

// Far wider than Jira allows; keeps a malformed span from padding a row without end.
const MAX_COLSPAN = 100

function escapeTablePipes(value: string): string {
  const result: string[] = []
  let slashes = 0
  for (const char of value) {
    if (char === '|' && slashes % 2 === 0) {
      result.push('\\')
    }
    result.push(char)
    slashes = char === '\\' ? slashes + 1 : 0
  }
  return result.join('')
}

function formatMarkdownTable(rows: string[][]): string {
  const columnCount = rows.reduce((max, row) => Math.max(max, row.length), 0)
  if (columnCount === 0) {
    return ''
  }
  const formatRow = (cells: string[]): string => {
    const padded = Array.from({ length: columnCount }, (_, index) => {
      const value = cells[index] ?? ''
      return value ? ` ${value} ` : ' '
    })
    return `|${padded.join('|')}|`
  }
  const [header, ...body] = rows
  const delimiter = `| ${Array.from({ length: columnCount }, () => '-').join(' | ')} |`
  return [formatRow(header), delimiter, ...body.map(formatRow)].join('\n')
}

function cellText(markdown: string): string {
  const line = markdown
    .split(/[\r\n]+/)
    .filter(Boolean)
    // HTML collapses plain leading spaces, which would flatten nested lists.
    .map((part, index) =>
      index > 0 ? part.replace(/^ +/, (indent) => '\u00a0'.repeat(indent.length)) : part
    )
    .join('<br>')
  return escapeTablePipes(line)
}

/** Places cells in columns, null where a merged cell reaches; null if merged rows do not line up. */
function tableGrid(table: unknown): (AdfRecord | null)[][] | null {
  const rows: (AdfRecord | null)[][] = []
  // Rows still covered, per column, by a rowspan that started above.
  const covered: number[] = []
  let merged = false
  for (const row of adfChildren(adfRecord(table).content)) {
    const cells: (AdfRecord | null)[] = []
    const skipCovered = (): void => {
      while (covered[cells.length] > 0) {
        covered[cells.length]--
        cells.push(null)
      }
    }
    for (const child of adfChildren(adfRecord(row).content)) {
      const cell = adfRecord(child)
      const attrs = adfRecord(cell.attrs)
      const colspan = Math.min(adfPositiveInteger(attrs.colspan), MAX_COLSPAN)
      const rowspan = adfPositiveInteger(attrs.rowspan)
      merged ||= colspan > 1 || rowspan > 1
      skipCovered()
      for (let offset = 0; offset < colspan; offset++) {
        if (covered[cells.length] > 0) {
          return null
        }
        covered[cells.length] = rowspan - 1
        cells.push(offset === 0 ? cell : null)
      }
    }
    skipCovered()
    if (cells.length) {
      rows.push(cells)
    }
  }
  return merged && rows.some((cells) => cells.length !== rows[0].length) ? null : rows
}

/** Renders an ADF table as GFM, splitting a cell's blocks by <br>; null if it has no clear columns. */
export function renderTable(
  table: unknown,
  renderCell: (content: unknown) => string
): string | null {
  // Lay out first: rendering a cell resolves its images, which must happen once.
  const grid = tableGrid(table)
  return (
    grid &&
    formatMarkdownTable(
      grid.map((cells) => cells.map((cell) => (cell ? cellText(renderCell(cell.content)) : '')))
    )
  )
}
