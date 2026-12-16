import type { PtyCellSize } from '../../shared/terminal/pty/pty-cell-size'

type ResizablePty = {
  resize(cols: number, rows: number, pixels?: [number, number]): void
}

// Internal redraw nudges carry only the grid. Keep the last measurement for that PTY.
const measuredCells = new WeakMap<ResizablePty, PtyCellSize>()

export function resizeNativePty(
  proc: ResizablePty,
  cols: number,
  rows: number,
  cell?: PtyCellSize
): void {
  if (process.platform === 'win32') {
    proc.resize(cols, rows)
    return
  }
  if (
    cell &&
    Number.isInteger(cell.width) &&
    Number.isInteger(cell.height) &&
    cell.width > 0 &&
    cell.height > 0
  ) {
    measuredCells.set(proc, cell)
  }
  const measured = measuredCells.get(proc)
  if (measured) {
    const width = cols * measured.width
    const height = rows * measured.height
    // Both pixel fields in struct winsize are unsigned shorts.
    if (width <= 65535 && height <= 65535) {
      proc.resize(cols, rows, [width, height])
      return
    }
  }
  proc.resize(cols, rows)
}
