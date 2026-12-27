import { SessionRepaintNudge } from '../../../daemon/sessions/session-repaint-nudge'

type PtySize = { cols: number; rows: number }

/**
 * A legacy relay answers a reattach with a bounded raw-output tail, not a screen. Once a TUI's
 * incremental updates overflow that tail, its first paint is gone and the body restores blank
 * (#49632). So after each viewer reattach the program is asked to redraw, the way the daemon does:
 * one row smaller and back, because a same-size resize sends no SIGWINCH. Without a known size yet,
 * the redraw waits for the viewer's first resize.
 */
export class LegacyRelayReattachRepaint {
  private readonly sizes = new Map<string, PtySize>()
  private readonly owed = new Set<string>()
  private readonly nudges = new Map<string, SessionRepaintNudge>()

  constructor(
    private readonly resizePty: (ptyId: string, cols: number, rows: number) => void,
    private readonly isLive: (ptyId: string) => boolean
  ) {}

  afterReattach(ptyId: string): void {
    if (this.sizes.has(ptyId)) {
      this.nudge(ptyId)
    } else {
      this.owed.add(ptyId)
    }
  }

  /** Call after forwarding a viewer resize: it owns the grid, and settles a redraw still owed. */
  noteResize(ptyId: string, cols: number, rows: number): void {
    this.sizes.set(ptyId, { cols, rows })
    this.nudges.get(ptyId)?.retire()
    if (this.owed.delete(ptyId)) {
      this.nudge(ptyId)
    }
  }

  forget(ptyId: string): void {
    this.sizes.delete(ptyId)
    this.owed.delete(ptyId)
    this.nudges.get(ptyId)?.retire()
    this.nudges.delete(ptyId)
  }

  clear(): void {
    for (const ptyId of [...this.sizes.keys(), ...this.owed]) {
      this.forget(ptyId)
    }
  }

  private nudge(ptyId: string): void {
    let nudge = this.nudges.get(ptyId)
    if (!nudge) {
      nudge = new SessionRepaintNudge()
      this.nudges.set(ptyId, nudge)
    }
    nudge.request(
      () => this.sizes.get(ptyId) ?? null,
      (cols, rows) => this.resizePty(ptyId, cols, rows),
      () => this.isLive(ptyId)
    )
  }
}
