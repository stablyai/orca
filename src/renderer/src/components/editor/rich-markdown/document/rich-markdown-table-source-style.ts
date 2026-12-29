import { createMarkdownFenceTracker } from '../../../../../../shared/markdown/markdown-fence-scanner'

const DELIMITER_ROW =
  /^(?=[^\n]*[:|]) {0,3}(?:\|[ \t]*)?:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*(?:\|[ \t]*)?$/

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

/** The serializer pads every table to its column widths. Returns a function that removes that padding
 *  from the canonical tables whose source is compact, so a merge sees no edits in untouched rows. */
export function createTablePaddingMatcher(source: string): (canonical: string) => string {
  const sourceLines = source.split('\n')
  const sourceTables = findTopLevelTables(sourceLines).map(({ start, end, header }) => ({
    header,
    compact: !sourceLines.slice(start, end).some((row, index) => index !== 1 && hasPaddedCell(row))
  }))
  if (!sourceTables.some((table) => table.compact)) {
    return (canonical) => canonical
  }
  const compactByHeader = new Map(sourceTables.map((table) => [table.header, table.compact]))
  return (canonical) => {
    const lines = canonical.split('\n')
    const tables = findTopLevelTables(lines)
    // Order survives a header edit; headers survive an added or removed table.
    const sameOrder = tables.length === sourceTables.length
    tables.forEach(({ start, end, header }, index) => {
      if (!(sameOrder ? sourceTables[index].compact : compactByHeader.get(header))) {
        return
      }
      for (let row = start; row < end; row += 1) {
        lines[row] =
          row === start + 1 ? lines[row].replace(/-{3,}/g, '---') : compactRow(lines[row])
      }
    })
    return lines.join('\n')
  }
}
