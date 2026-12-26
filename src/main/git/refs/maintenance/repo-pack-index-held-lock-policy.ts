export type HeldLockIndexBlocker =
  | 'platform'
  | 'pack_bitmap'
  | 'gc_running'
  | 'git_version'
  | 'git_config'
  | 'older_packs'
  | 'index_busy'
  | 'store_changed'

/** One look at a clone whose pack index has fallen behind while Git's maintenance holds its lock. */
export type HeldLockIndexAttempt = {
  repoKey: string
  enabled: boolean
  /** `would_write`: every check passed but the option is off. `rolled_back`: a pack went mid-swap. */
  outcome: 'written' | 'would_write' | 'blocked' | 'failed' | 'rolled_back'
  blockedBy?: HeldLockIndexBlocker
  unindexedPacks: number
  lockAgeMs: number
  elapsedMs: number
}

type HeldLockIndexPolicy = {
  /** The user's experimental choice; read before each attempt. */
  isEnabled: () => boolean
  reportAttempt: (attempt: HeldLockIndexAttempt) => void
}

let policy: HeldLockIndexPolicy | null = null

export function setHeldLockIndexPolicy(next: HeldLockIndexPolicy | null): void {
  policy = next
}

export function isHeldLockIndexEnabled(): boolean {
  return policy?.isEnabled() ?? false
}

export function reportHeldLockIndexAttempt(attempt: HeldLockIndexAttempt): void {
  policy?.reportAttempt(attempt)
}
