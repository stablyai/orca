import type { TerminalDocumentBuffer, TerminalDocumentTerminal } from '../document-terminal-shape'

/**
 * The last line a scrolled-back reader sees, counted in whole lines from the cursor's, and how far
 * into it the view ends. A count of rows would point elsewhere once long lines wrap at other columns.
 */
export type TerminalScrollAnchor = { linesToCursor: number; cells: number }

function firstRowOfLine(buffer: TerminalDocumentBuffer, row: number): number {
  let first = row
  while (first > 0 && buffer.getLine(first)?.isWrapped) {
    first--
  }
  return first
}

function lastRowOfLine(buffer: TerminalDocumentBuffer, row: number): number {
  let last = row
  while (buffer.getLine(last + 1)?.isWrapped) {
    last++
  }
  return last
}

/** Null while the newest rows show: a rewrap then stays with them. */
export function readScrollAnchor(term: TerminalDocumentTerminal): TerminalScrollAnchor | null {
  const buffer = term.buffer.active
  if (buffer.viewportY >= buffer.baseY) {
    return null
  }
  const bottom = buffer.viewportY + term.rows - 1
  const line = firstRowOfLine(buffer, bottom)
  const cursor = firstRowOfLine(buffer, buffer.baseY + buffer.cursorY)
  let lines = 0
  for (let row = Math.min(line, cursor) + 1; row <= Math.max(line, cursor); row++) {
    if (!buffer.getLine(row)?.isWrapped) {
      lines++
    }
  }
  return {
    linesToCursor: line <= cursor ? lines : -lines,
    cells: (bottom - line + 1) * term.cols
  }
}

export function scrollToAnchor(term: TerminalDocumentTerminal, anchor: TerminalScrollAnchor): void {
  const buffer = term.buffer.active
  let line = firstRowOfLine(buffer, buffer.baseY + buffer.cursorY)
  for (let left = anchor.linesToCursor; left > 0 && line > 0; left--) {
    line = firstRowOfLine(buffer, line - 1)
  }
  for (let left = anchor.linesToCursor; left < 0; left++) {
    line = lastRowOfLine(buffer, line) + 1
  }
  const bottom = Math.min(
    lastRowOfLine(buffer, line),
    line + Math.ceil(anchor.cells / term.cols) - 1
  )
  // Not term.scrollLines: right after a resize that still measures from the old grid's scroll height.
  term._core?._bufferService?.scrollLines(Math.max(0, bottom - term.rows + 1) - buffer.viewportY)
  term.refresh(0, term.rows - 1)
}
