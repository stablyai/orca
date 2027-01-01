import type { TerminalSnapshot } from '../../protocol/terminal-snapshot'

// Main attaches first, a hidden pane of a big session up to several seconds later.
const KEEP_MS = 10_000
const MAX_CHARS = 16 * 1024 * 1024

type RecentRestore = {
  live: TerminalSnapshot
  full: TerminalSnapshot
  chars: number
  expiry: ReturnType<typeof setTimeout>
}

/** An app start attaches each mounted terminal twice, first for main and then for its pane; the second reuses the first's rebuilt history. */
export class RecentRestores {
  private readonly bySession = new Map<string, RecentRestore>()
  private chars = 0

  keep(sessionId: string, live: TerminalSnapshot, full: TerminalSnapshot): void {
    this.forget(sessionId)
    // Output that arrived in between is in `full` only, so a later live copy could not be matched to it.
    if (live.outputSequence === undefined || live.outputSequence !== full.outputSequence) {
      return
    }
    const chars = live.snapshotAnsi.length + full.snapshotAnsi.length + full.scrollbackAnsi.length
    if (this.chars + chars > MAX_CHARS) {
      return
    }
    const expiry = setTimeout(() => this.forget(sessionId), KEEP_MS)
    expiry.unref?.()
    this.bySession.set(sessionId, { live, full, chars, expiry })
    this.chars += chars
  }

  /** The rebuilt history, if the terminal has neither printed, resized nor been cleared since. */
  take(
    sessionId: string,
    live: TerminalSnapshot,
    scrollbackRows = Infinity
  ): TerminalSnapshot | null {
    const recent = this.bySession.get(sessionId)
    // A deeper copy than asked for stays kept for the pane's own unlimited attach.
    if (!recent || recent.full.scrollbackLines > scrollbackRows) {
      return null
    }
    this.forget(sessionId)
    return isSameScreen(recent.live, live) ? recent.full : null
  }

  private forget(sessionId: string): void {
    const recent = this.bySession.get(sessionId)
    if (recent) {
      clearTimeout(recent.expiry)
      this.bySession.delete(sessionId)
      this.chars -= recent.chars
    }
  }
}

function isSameScreen(a: TerminalSnapshot, b: TerminalSnapshot): boolean {
  return (
    a.outputSequence === b.outputSequence &&
    a.cols === b.cols &&
    a.rows === b.rows &&
    a.snapshotAnsi === b.snapshotAnsi &&
    a.scrollbackAnsi === b.scrollbackAnsi &&
    a.rehydrateSequences === b.rehydrateSequences
  )
}
