import { terminalDisplayWidth } from '#shared/terminal/display-width/terminal-display-width'
import { MAX_TAIL_CHARS } from './terminal-tail-limits'
import { retainedRowSnapshot, type RetainedTerminalRow } from './terminal-tail-redraw-row'

type RowBelow = Readonly<Pick<RetainedTerminalRow, 'text' | 'completed' | 'cut'>>

/** Rows under the cursor, nearest first; no read shows them until the cursor comes back down. */
export type RetainedTailRowsBelow = readonly RowBelow[]

// Wide cells only start here, apart from rare symbols; most rows skip the slow exact count.
const MAYBE_WIDE_RE = /[\u2e80-\uffff]/

/** Whether `text` takes more than one row at `columns`; false when the width is unknown. */
export function wrapsAt(text: string, columns: number | undefined): boolean {
  return (
    columns !== undefined &&
    (text.length > columns || (text.length * 2 > columns && MAYBE_WIDE_RE.test(text))) &&
    terminalDisplayWidth(text) > columns
  )
}

/** Cut the rows under `cursorRow` off `rows`, keeping the nearest ones within the tail's cap. */
export function takeRowsBelow(
  rows: RetainedTerminalRow[],
  cursorRow: number
): RetainedTailRowsBelow {
  const rowsBelow: RowBelow[] = []
  let characters = 0
  for (const row of rows.splice(cursorRow + 1)) {
    const text = retainedRowSnapshot(row)
    characters += text.length
    if (characters > MAX_TAIL_CHARS) {
      break
    }
    rowsBelow.push({ text, completed: row.completed, cut: row.cut })
  }
  return rowsBelow
}

export function hasRowsBelowCursor(
  cursor: { rowsBelow?: RetainedTailRowsBelow } | null | undefined
): boolean {
  return cursor?.rowsBelow !== undefined
}

export function rowsBelowCharacters(rowsBelow: RetainedTailRowsBelow = []): number {
  let characters = 0
  for (const row of rowsBelow) {
    characters += row.text.length
  }
  return characters
}

export function rowsBelowMatch(
  left: RetainedTailRowsBelow = [],
  right: RetainedTailRowsBelow = []
): boolean {
  return (
    left === right ||
    (left.length === right.length &&
      left.every((row, index) => {
        const other = right[index]
        return (
          other?.text === row.text && other.completed === row.completed && other.cut === row.cut
        )
      }))
  )
}
