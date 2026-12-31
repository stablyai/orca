import type { Terminal } from '@xterm/xterm'
import { onTerminalScrollIntentFollowOutput } from '@/lib/pane-manager/terminal-scroll/terminal-scroll-intent'
import { HIDDEN_OUTPUT_RESTORE_FLOOD_SUPPRESS_MS } from './hidden-output-restore-limits'

/** Holds restores back while output floods the pane, then heals it with one repaint. */
export class RestoreFloodCooldown {
  private suppressedUntil = 0
  private lastOutputAt = 0
  private afterLastOutput = false
  private repaintTimer: ReturnType<typeof setTimeout> | null = null
  private cancelPark: (() => void) | null = null
  /** The last image already missed output that the queue could not hold. */
  outranRestore = false

  get active(): boolean {
    return Date.now() < this.suppressedUntil
  }

  get repaintPending(): boolean {
    return this.repaintTimer !== null || this.cancelPark !== null
  }

  /** The pending repaint may be far off, since it waits for the program to stop printing. */
  get waitsForLastOutput(): boolean {
    return this.repaintPending && this.afterLastOutput
  }

  extend(): void {
    this.suppressedUntil = Date.now() + HIDDEN_OUTPUT_RESTORE_FLOOD_SUPPRESS_MS
  }

  noteOutput(): void {
    this.lastOutputAt = Date.now()
  }

  /** Every call restarts the wait, so the repaint fires once, after the last backpressure signal. */
  repaintOnceQuiet(
    terminal: Terminal,
    isCurrent: () => boolean,
    repaint: () => void,
    opts: { afterLastOutput?: boolean } = {}
  ): void {
    this.cancelRepaint()
    this.afterLastOutput = opts.afterLastOutput === true
    const repaintIfQuiet = (whenQuiet: () => void): void => {
      const quietIn = this.lastOutputAt + HIDDEN_OUTPUT_RESTORE_FLOOD_SUPPRESS_MS - Date.now()
      if (opts.afterLastOutput && quietIn > 0) {
        wait(quietIn)
      } else {
        whenQuiet()
      }
    }
    const wait = (ms: number): void => {
      this.repaintTimer = setTimeout(() => {
        this.repaintTimer = null
        if (isCurrent()) {
          // Output can resume while the repaint waits for the user to scroll back down.
          repaintIfQuiet(() =>
            this.repaintWhenFollowingOutput(terminal, isCurrent, () => repaintIfQuiet(repaint))
          )
        }
      }, ms)
    }
    wait(HIDDEN_OUTPUT_RESTORE_FLOOD_SUPPRESS_MS)
  }

  cancelRepaint(): void {
    this.cancelPark?.()
    this.cancelPark = null
    if (this.repaintTimer !== null) {
      clearTimeout(this.repaintTimer)
      this.repaintTimer = null
    }
  }

  reset(): void {
    this.suppressedUntil = 0
    this.outranRestore = false
    this.cancelRepaint()
  }

  // Why: the repaint replays a full snapshot, which repositions the viewport; a user reading scrollback must not be yanked to the bottom, so hold it until their own scroll intent returns to follow-output.
  private repaintWhenFollowingOutput(
    terminal: Terminal,
    isCurrent: () => boolean,
    repaint: () => void
  ): void {
    let repainted = false
    const cancelPark = onTerminalScrollIntentFollowOutput(terminal, () => {
      repainted = true
      this.cancelPark = null
      if (isCurrent()) {
        repaint()
      }
    })
    if (!repainted) {
      this.cancelPark = cancelPark
    }
  }
}
