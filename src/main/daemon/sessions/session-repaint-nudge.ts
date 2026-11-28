import { TERMINAL_VIEWPORT_MIN_ROWS } from '../../../shared/terminal/viewport/terminal-viewport'

// Why: long enough for the program to read the shorter size before the grid comes back.
const REPAINT_RESTORE_MS = 250

type PtySize = { cols: number; rows: number }

/** The redraw a clear asks the PTY's program for, bound beside the PTY's own resize. */
export type ScrollbackClearRepaint = {
  requestRepaint(): void
}

/** Asks the PTY's program to redraw after a clear, where the clear would otherwise leave it stale. Windows
 *  PowerShell keeps its own row cache and is redrawn by the clear's Ctrl+L nudge at an empty prompt; every
 *  other program keeps drawing as if its last frame were still on screen, so a main-screen TUI that diffs
 *  its frame would leave the cleared rows blank until it happened to rewrite them. */
export function repaintAfterScrollbackClear(
  repaint: ScrollbackClearRepaint | undefined,
  platform: NodeJS.Platform,
  onEmptyPowerShellPrompt: boolean
): void {
  if (platform !== 'win32' || !onEmptyPowerShellPrompt) {
    repaint?.requestRepaint()
  }
}

/** Asks the PTY's program to redraw by resizing it one row smaller and back: a same-size resize
 *  sends no SIGWINCH. It lives beside the PTY so the way back survives a lost client, and only the
 *  PTY moves, so the grid attaches read stays real. A real resize meanwhile owns the grid. */
export class SessionRepaintNudge {
  /** The grid the nudge in flight restores; a request meanwhile shares that nudge. */
  private inFlight: PtySize | null = null

  /** A real resize owns the grid: the nudge in flight neither restores nor absorbs later requests. */
  retire(): void {
    this.inFlight = null
  }

  request(
    readGrid: () => PtySize | null,
    resizePty: (cols: number, rows: number) => void,
    isLive: () => boolean
  ): void {
    const grid = readGrid()
    if (this.inFlight || !grid || grid.cols < 1 || grid.rows < 1) {
      return
    }
    const { cols, rows } = grid
    const nudge = { cols, rows }
    this.inFlight = nudge
    resizePty(cols, rows > TERMINAL_VIEWPORT_MIN_ROWS ? rows - 1 : rows + 1)
    setTimeout(() => {
      if (this.inFlight === nudge) {
        this.inFlight = null
        if (isLive()) {
          resizePty(cols, rows)
        }
      }
    }, REPAINT_RESTORE_MS).unref?.()
  }
}
