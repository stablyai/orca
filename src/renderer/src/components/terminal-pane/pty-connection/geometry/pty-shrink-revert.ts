import type { ConnectPanePtySession } from '../connect-pane-pty-session'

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
  // An origin older than the window was seen by the program; a later shrink must start from the current grid.
  const origin =
    watch.shrinkOrigin !== null &&
    now - watch.shrinkOrigin.at <= PTY_SHRINK_REVERT_REPAINT_WINDOW_MS
      ? watch.shrinkOrigin
      : null
  if (rows < watch.rows) {
    const shrinkOrigin = origin ?? { cols: watch.cols, rows: watch.rows, at: now }
    return { watch: { cols, rows, shrinkOrigin }, repaint: false }
  }
  if (origin === null) {
    return { watch: { cols, rows, shrinkOrigin: null }, repaint: false }
  }
  const reverted = cols === origin.cols && rows === origin.rows
  return {
    watch: { cols, rows, shrinkOrigin: !reverted && rows < origin.rows ? origin : null },
    repaint: reverted
  }
}

/** Tracks the grids this pane actually sent to its PTY and nudges a repaint when a row shrink is quickly undone. */
export function bindPtyShrinkRevertRepaint(session: ConnectPanePtySession): void {
  let watch: PtyGridWatch | null = null
  let watchPtyId: string | null = null

  session.seedPtyGridWatch = (ptyId: string, grid: { cols: number; rows: number }): void => {
    watch = { ...grid, shrinkOrigin: null }
    watchPtyId = ptyId
  }

  session.notePtyGridForwarded = (cols: number, rows: number): void => {
    const ptyId = session.transport.getPtyId()
    const next = notePtyGrid(watchPtyId === ptyId ? watch : null, cols, rows, performance.now())
    watch = next.watch
    watchPtyId = ptyId
    if (next.repaint) {
      session.requestRemoteProgramRedraw?.('pty-shrink-reverted')
    }
  }
}
