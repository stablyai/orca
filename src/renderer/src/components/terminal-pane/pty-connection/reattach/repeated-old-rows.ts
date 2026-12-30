import type { IMarker, Terminal } from '@xterm/xterm'

/** Drops the rows above `seam` if the text painted below it repeats all of them; otherwise keeps both. */
export function dropRepeatedOldRows(
  terminal: Pick<Terminal, 'buffer' | 'rows'> & { options: { scrollback?: number } },
  seam: Pick<IMarker, 'line'>
): void {
  const buffer = terminal.buffer.active
  const oldRows = seam.line
  if (buffer.type !== 'normal' || oldRows <= 0 || buffer.length < oldRows * 2) {
    return
  }
  const rows = Array.from(
    { length: buffer.length },
    (_, row) => buffer.getLine(row)?.translateToString(true) ?? ''
  )
  if (!repeatsFirstRows(rows, oldRows)) {
    return
  }
  // xterm drops rows from the top only when its limit shrinks.
  const { scrollback } = terminal.options
  terminal.options.scrollback = Math.max(0, buffer.length - oldRows - terminal.rows)
  terminal.options.scrollback = scrollback
}

/** Whether the first `count` rows appear again, in one piece, in the rest. Linear (Knuth-Morris-Pratt). */
function repeatsFirstRows(rows: readonly string[], count: number): boolean {
  const fallback = [0]
  let matched = 0
  for (let row = 1; row < rows.length; row += 1) {
    if (row === count) {
      matched = 0
    }
    while (matched > 0 && rows[row] !== rows[matched]) {
      matched = fallback[matched - 1]
    }
    matched += rows[row] === rows[matched] ? 1 : 0
    if (row < count) {
      fallback.push(matched)
    } else if (matched === count) {
      return true
    }
  }
  return false
}
