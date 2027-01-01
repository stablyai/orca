// Backslash distinguishes literal pipe from cell separator; only a pipe and the backslash run before it are escaped, other backslashes stay as written.

/** Whether the pipe ending `value` separates cells rather than belonging to one. */
function endsWithUnescapedPipe(value: string): boolean {
  if (!value.endsWith('|')) {
    return false
  }
  let backslashes = 0
  for (let index = value.length - 2; index >= 0 && value[index] === '\\'; index -= 1) {
    backslashes += 1
  }
  return backslashes % 2 === 0
}

/** Splits on the pipes no backslash claimed, carrying each escape into the cell it belongs to. */
function splitOnUnescapedPipes(value: string): string[] {
  const cells: string[] = []
  let cell = ''
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index]!
    if (char === '\\' && index + 1 < value.length) {
      cell += char + value[index + 1]!
      index += 1
      continue
    }
    if (char === '|') {
      cells.push(cell)
      cell = ''
      continue
    }
    cell += char
  }
  cells.push(cell)
  return cells
}

/** A table row's cells, with the optional leading and trailing pipes taken off. */
export function splitTableRow(line: string): string[] {
  const trimmed = line.trim()
  const body = trimmed.startsWith('|') ? trimmed.slice(1) : trimmed
  const cells = splitOnUnescapedPipes(body)
  if (endsWithUnescapedPipe(body)) {
    cells.pop()
  }
  return cells.map((cell) =>
    cell
      .trim()
      .replace(/\\+\|?/g, (run) =>
        run.endsWith('|') ? `${run.slice(0, run.length / 2 - 1)}|` : run
      )
  )
}

/** A cell's own pipes, and the backslashes before them, hidden from the row syntax that would split on them. */
export function escapeTableCell(cell: string): string {
  return cell.replace(/\\+\|?|\|/g, (run) =>
    run.endsWith('|') ? `${run.slice(0, -1).repeat(2)}\\|` : run
  )
}

/** The dashed row under a header, which is what makes the line above it a table rather than text. */
export function isTableSeparator(header: string, line: string): boolean {
  // A row opening `- ` is a list item, which GFM reads before a table; an indented header is code or prose.
  if (!header.includes('|') || /^(?: {4}| {0,3}\t)/.test(header) || /^\s*-\s/.test(line)) {
    return false
  }
  const cells = splitTableRow(line)
  const trimmed = line.trim()
  // As on desktop, a lone cell without both outer pipes needs three dashes, so a `-` line stays text.
  const delimiter =
    cells.length === 1 && !(trimmed.startsWith('|') && trimmed.endsWith('|'))
      ? /^:?-{3,}:?$/
      : /^:?-+:?$/
  return (
    cells.length === splitTableRow(header).length && cells.every((cell) => delimiter.test(cell))
  )
}

/** The column alignment a separator cell's colons ask for, as the header cell's `align` value. */
export function separatorAlignment(cell: string): 'left' | 'center' | 'right' | null {
  if (cell.endsWith(':')) {
    return cell.startsWith(':') ? 'center' : 'right'
  }
  return cell.startsWith(':') ? 'left' : null
}

/** The separator cell that reads back as a header cell's `align` value. */
export function alignedSeparator(align: string | null): string {
  const left = align === 'left' || align === 'center' ? ':' : ''
  const right = align === 'right' || align === 'center' ? ':' : ''
  return `${left}---${right}`
}
