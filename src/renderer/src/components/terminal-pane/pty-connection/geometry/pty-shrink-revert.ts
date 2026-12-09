// Node TUIs read the grid when they handle SIGWINCH, so a shrink undone this fast can look like no resize at all.
export const PTY_SHRINK_REVERT_REPAINT_WINDOW_MS = 1_000

export type PtyGridWatch = {
  cols: number
  rows: number
  // Grid the PTY had before the current row shrink began.
  shrinkOrigin: { cols: number; rows: number; at: number } | null
}

/** A row shrink drops the lines below the cursor in every emulator; a quick return to the prior grid hides that from the program, so it never repaints them. */
export function notePtyGrid(
  watch: PtyGridWatch | null,
  cols: number,
  rows: number,
  now: number
): { watch: PtyGridWatch; repaint: boolean } {
  if (!watch) {
    return { watch: { cols, rows, shrinkOrigin: null }, repaint: false }
  }
  if (rows < watch.rows) {
    const shrinkOrigin = watch.shrinkOrigin ?? { cols: watch.cols, rows: watch.rows, at: now }
    return { watch: { cols, rows, shrinkOrigin }, repaint: false }
  }
  const origin = watch.shrinkOrigin
  if (origin === null) {
    return { watch: { cols, rows, shrinkOrigin: null }, repaint: false }
  }
  const reverted = cols === origin.cols && rows === origin.rows
  return {
    watch: { cols, rows, shrinkOrigin: !reverted && rows < origin.rows ? origin : null },
    repaint: reverted && now - origin.at <= PTY_SHRINK_REVERT_REPAINT_WINDOW_MS
  }
}
