import type { TerminalSnapshot } from '../../protocol/terminal-snapshot'
import { sleptScreenAfter, type RefusedScreen, type SleptScreen } from './daemon-slept-screen-fold'

const FULL_CHECKPOINT_COOLDOWN_MS = 45_000

/** Which sessions still owe a checkpoint, and of what kind. */
export class CheckpointNeeds {
  /** Versions, so output that arrives during a checkpoint keeps the session dirty. */
  readonly dirty = new Map<string, number>()
  readonly full = new Set<string>()
  readonly live = new Set<string>()
  readonly continuity = new Set<string>()
  /** Running shells that began on their old rows; until a first take the files hold nothing newer. */
  readonly seeded = new Set<string>()
  /** Rows on disk, wrapped ones counted once in the log; unknown until this app's first full save. */
  readonly savedRows = new Map<string, number>()
  readonly lastFullAt = new Map<string, number>()
  /** Damaged tabs whose files a save has not replaced yet. */
  readonly sleptScreens = new Map<string, SleptScreen>()
  /** What a refused save held without the files' rows; the daemon may have dropped some of it since. */
  readonly refusedScreens = new Map<string, RefusedScreen>()

  // A session without a checkpoint must write its first snapshot immediately.
  isCoolingDown(sessionId: string): boolean {
    const last = this.lastFullAt.get(sessionId)
    if (last === undefined) {
      return false
    }
    const elapsed = Date.now() - last
    // A backward clock jump must not extend cooldown.
    return elapsed >= 0 && elapsed < FULL_CHECKPOINT_COOLDOWN_MS
  }

  /** A save the disk refused; `durable` also holds the files' rows unless it is `live` itself. */
  holdRefusedSave(sessionId: string, durable: TerminalSnapshot, live: RefusedScreen): void {
    if (durable === live.snapshot) {
      this.refusedScreens.set(sessionId, live)
    } else {
      this.sleptScreens.set(sessionId, sleptScreenAfter(durable, live.seq))
    }
  }

  /** Output may be missing between the files and the daemon, so the next save must check and join. */
  oweAfterGap(sessionId: string): void {
    this.full.add(sessionId)
    this.continuity.add(sessionId)
  }

  dropHeldScreens(sessionId: string): void {
    this.sleptScreens.delete(sessionId)
    this.refusedScreens.delete(sessionId)
  }

  dropOwed(sessionId: string): void {
    this.full.delete(sessionId)
    this.live.delete(sessionId)
    this.continuity.delete(sessionId)
  }

  forget(sessionId: string): void {
    this.dirty.delete(sessionId)
    this.dropOwed(sessionId)
    this.seeded.delete(sessionId)
    this.savedRows.delete(sessionId)
    this.lastFullAt.delete(sessionId)
    this.dropHeldScreens(sessionId)
  }

  clearDirty(): void {
    this.dirty.clear()
    this.lastFullAt.clear()
  }

  clearOwed(): void {
    this.full.clear()
    this.live.clear()
    this.continuity.clear()
    this.seeded.clear()
    this.savedRows.clear()
    this.sleptScreens.clear()
    this.refusedScreens.clear()
  }
}
