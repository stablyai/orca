import { createMarkdownFenceTracker } from '#shared/markdown/markdown-fence-scanner'

const DELIMITER_ROW =
  /^(?=[^\n]*[:|]) {0,3}(?:\|[ \t]*)?:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*(?:\|[ \t]*)?$/

const SPACE_BESIDE_TEXT = /[^| ] +\||\| +[^| ]/

/** `end` is exclusive; the delimiter row is `start + 1`. */
type PipeTable = { start: number; end: number; header: string }

function findTopLevelTables(lines: readonly string[]): PipeTable[] {
  const tables: PipeTable[] = []
  const fences = createMarkdownFenceTracker()
  for (let start = 0; start < lines.length; start += 1) {
    const line = lines[start]
    if (
      fences.consume(line) ||
      fences.insideFence ||
      !line.includes('|') ||
      !DELIMITER_ROW.test(lines[start + 1] ?? '')
    ) {
      continue
    }
    let end = start + 2
    while (end < lines.length && lines[end].includes('|') && !fences.consume(lines[end])) {
      end += 1
    }
    const header = line
      .trim()
      .replace(/^\||\|$/g, '')
      .split('|')
      .map((cell) => cell.trim())
      .join('|')
    tables.push({ start, end, header })
    start = end - 1
  }
  return tables
}

/** Whether the text is one pipe table and nothing else, so that each line is a row. */
export function isPipeTable(text: string): boolean {
  const lines = text.split('\n')
  const table = findTopLevelTables(lines).at(0)
  return table?.start === 0 && table.end === lines.length
}

// Counted by hand: / {2,}\|/ is quadratic on a long run of spaces with no pipe after it.
function countTrailingSpaces(cell: string): number {
  let count = 0
  while (cell[cell.length - 1 - count] === ' ') {
    count += 1
  }
  return count
}

function hasPaddedCell(row: string): boolean {
  return row
    .split('|')
    .slice(0, -1)
    .some((cell) => {
      const spaces = countTrailingSpaces(cell)
      return spaces > 1 && spaces < cell.length
    })
}

function compactRow(row: string): string {
  const indent = row.length - row.trimStart().length
  const cells = row.slice(indent).split('|')
  return (
    row.slice(0, indent) +
    cells
      .map((cell) => cell.slice(0, cell.length - Math.max(0, countTrailingSpaces(cell) - 1)))
      .join('|')
  )
}

/** Leaves the row's indentation and escaped pipes alone, and a backslash apart from its pipe. */
function withoutPipeSpaces(compact: string): string {
  return compact.replace(/([^\s\\]) (?=\|)/g, '$1').replace(/(^|[^\\])\| /g, '$1|')
}

/** The serializer pads every table to its column widths. Returns a function that removes that padding
 *  from the canonical tables whose source is compact (`| a | b |` or `|a|b|`), so a merge sees no edits in untouched rows. */
export function createTablePaddingMatcher(source: string): (canonical: string) => string {
  const sourceLines = source.split('\n')
  const sourceTables = findTopLevelTables(sourceLines).map(({ start, end, header }) => {
    const rows = sourceLines.slice(start, end).filter((_, index) => index !== 1)
    return {
      header,
      compact: !rows.some(hasPaddedCell),
      // Spaces in a table without any text say nothing about its style.
      tight:
        rows.some((row) => /[^| ]/.test(row)) &&
        !rows.some((row) => SPACE_BESIDE_TEXT.test(row.trim()))
    }
  })
  if (!sourceTables.some((table) => table.compact)) {
    return (canonical) => canonical
  }
  const tableByHeader = new Map(sourceTables.map((table) => [table.header, table]))
  return (canonical) => {
    const lines = canonical.split('\n')
    const tables = findTopLevelTables(lines)
    // Order survives a header edit; headers survive an added or removed table.
    const sameOrder = tables.length === sourceTables.length
    tables.forEach(({ start, end, header }, index) => {
      const table = sameOrder ? sourceTables[index] : tableByHeader.get(header)
      if (!table?.compact) {
        return
      }
      for (let row = start; row < end; row += 1) {
        const compact =
          row === start + 1 ? lines[row].replace(/-{3,}/g, '---') : compactRow(lines[row])
        lines[row] = table.tight ? withoutPipeSpaces(compact) : compact
      }
    })
    return lines.join('\n')
  }
}
