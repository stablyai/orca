import type { SleptScreen } from './daemon-slept-screen-fold'

const FULL_CHECKPOINT_COOLDOWN_MS = 45_000

/** `seeded`: the shell already shows old rows, perhaps not all of them. */
export type HeldFilesShell = {
  cwd: string
  cols: number
  rows: number
  seeded: boolean
  position?: string | undefined
}

/** Which sessions still owe a checkpoint, and of what kind. */
export class CheckpointNeeds {
  /** Versions, so output that arrives during a checkpoint keeps the session dirty. */
  readonly dirty = new Map<string, number>()
  readonly full = new Set<string>()
  readonly live = new Set<string>()
  readonly continuity = new Set<string>()
  readonly lastFullAt = new Map<string, number>()
  /** Damaged tabs whose files a save has not replaced yet. */
  readonly sleptScreens = new Map<string, SleptScreen>()
  /** New shells of tabs whose old files can't be read yet; nothing is saved until they can. */
  readonly heldFiles = new Map<string, HeldFilesShell>()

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
    this.lastFullAt.delete(sessionId)
    this.sleptScreens.delete(sessionId)
    this.heldFiles.delete(sessionId)
  }

  clearDirty(): void {
    this.dirty.clear()
    this.lastFullAt.clear()
  }

  clearOwed(): void {
    this.full.clear()
    this.live.clear()
    this.continuity.clear()
    this.sleptScreens.clear()
    this.heldFiles.clear()
  }
}
