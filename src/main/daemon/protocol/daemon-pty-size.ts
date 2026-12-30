const DEFAULT_COLS = 80
const DEFAULT_ROWS = 24
export const MIN_TERMINAL_COLS = 2
export const MAX_TERMINAL_COLS = 65_535
export const MAX_TERMINAL_ROWS = 65_535
export const MAX_TERMINAL_CELLS = 4_000_000

export function isValidPtySize(cols: number, rows: number): boolean {
  return Number.isFinite(cols) && Number.isFinite(rows) && cols >= 1 && rows >= 1
}

export function assertCreatePtySizeWithinBounds(cols: number, rows: number): void {
  if (
    (Number.isFinite(cols) && cols > MAX_TERMINAL_COLS) ||
    (Number.isFinite(rows) && rows > MAX_TERMINAL_ROWS)
  ) {
    throw new Error(`Invalid terminal dimensions: ${cols}x${rows}`)
  }
  const normalized = normalizePtySize(cols, rows)
  if (normalized.cols * normalized.rows > MAX_TERMINAL_CELLS) {
    throw new Error(`Invalid terminal dimensions: ${cols}x${rows}`)
  }
}

export function normalizePtySize(cols: number, rows: number): { cols: number; rows: number } {
  if (isValidPtySize(cols, rows)) {
    return {
      cols: Math.min(MAX_TERMINAL_COLS, Math.max(MIN_TERMINAL_COLS, Math.floor(cols))),
      rows: Math.min(MAX_TERMINAL_ROWS, Math.max(1, Math.floor(rows)))
    }
  }
  return { cols: DEFAULT_COLS, rows: DEFAULT_ROWS }
}

/** Validates and clamps a live resize request to match the native terminal host contract. */
export function normalizeResizePtySize(
  cols: number,
  rows: number
): { cols: number; rows: number } | null {
  if (!isValidPtySize(cols, rows)) {
    return null
  }
  if (!Number.isInteger(cols) || !Number.isInteger(rows)) {
    throw new Error(`Invalid terminal resize dimensions: ${cols}x${rows}`)
  }
  if (cols > MAX_TERMINAL_COLS || rows > MAX_TERMINAL_ROWS || cols * rows > MAX_TERMINAL_CELLS) {
    throw new Error(`Invalid terminal resize dimensions: ${cols}x${rows}`)
  }
  return {
    cols: Math.max(MIN_TERMINAL_COLS, cols),
    rows
  }
}
