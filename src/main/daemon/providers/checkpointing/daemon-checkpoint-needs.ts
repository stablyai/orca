import type { SleptScreen } from './daemon-slept-screen-fold'

const FULL_CHECKPOINT_COOLDOWN_MS = 45_000

/** Which sessions still owe a checkpoint, and of what kind. */
export class CheckpointNeeds {
  /** Versions, so output that arrives during a checkpoint keeps the session dirty. */
  readonly dirty = new Map<string, number>()
  readonly full = new Set<string>()
  readonly live = new Set<string>()
  readonly continuity = new Set<string>()
  /** Running shells that began on the old rows the files hold; a first take has all their output since. */
  readonly seededFromFiles = new Set<string>()
  readonly lastFullAt = new Map<string, number>()
  /** Damaged tabs whose files a save has not replaced yet. */
  readonly sleptScreens = new Map<string, SleptScreen>()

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

  forget(sessionId: string): void {
    this.dirty.delete(sessionId)
    this.full.delete(sessionId)
    this.live.delete(sessionId)
    this.continuity.delete(sessionId)
    this.seededFromFiles.delete(sessionId)
    this.lastFullAt.delete(sessionId)
    this.sleptScreens.delete(sessionId)
  }

  clearDirty(): void {
    this.dirty.clear()
    this.lastFullAt.clear()
  }

  clearOwed(): void {
    this.full.clear()
    this.live.clear()
    this.continuity.clear()
    this.seededFromFiles.clear()
    this.sleptScreens.clear()
  }
}
