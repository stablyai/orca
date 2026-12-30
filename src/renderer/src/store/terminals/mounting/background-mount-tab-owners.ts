const MAX_TRACKED_OWNER_CHANGES = 64
export const EMPTY_WORKTREE_IDS: ReadonlySet<string> = new Set()

/** Mutable per-worktree tab-set map with a monotonic version and bounded change log so pruning skips unchanged inputs and visits only dirty owners. */
export class BackgroundMountTabOwners extends Map<string, ReadonlySet<string>> {
  private currentVersion = 0
  private fullResyncVersion = 0
  private readonly changeLog = Array.from<string | undefined>({
    length: MAX_TRACKED_OWNER_CHANGES
  })

  constructor(entries?: readonly (readonly [string, ReadonlySet<string>])[] | null) {
    super()
    if (entries) {
      for (const [worktreeId, tabIds] of entries) {
        this.set(worktreeId, tabIds)
      }
    }
  }

  get version(): number {
    return this.currentVersion
  }

  private recordChange(worktreeId: string): void {
    this.changeLog[this.currentVersion % MAX_TRACKED_OWNER_CHANGES] = worktreeId
    this.currentVersion += 1
  }

  override set(worktreeId: string, value: ReadonlySet<string>): this {
    if (super.has(worktreeId) && super.get(worktreeId) === value) {
      return this
    }
    super.set(worktreeId, value)
    this.recordChange(worktreeId)
    return this
  }

  override delete(worktreeId: string): boolean {
    if (!super.delete(worktreeId)) {
      return false
    }
    this.recordChange(worktreeId)
    return true
  }

  override clear(): void {
    if (this.size === 0) {
      return
    }
    super.clear()
    this.changeLog.fill(undefined)
    this.currentVersion += 1
    this.fullResyncVersion = this.currentVersion
  }

  /** Returns worktree IDs mutated since `sinceVersion`, or null when a full scan is required. */
  readChangedWorktreeIdsSince(
    sinceVersion: number
  ): ReadonlySet<string> | readonly string[] | null {
    if (sinceVersion === this.currentVersion) {
      return EMPTY_WORKTREE_IDS
    }
    if (
      sinceVersion < 0 ||
      sinceVersion > this.currentVersion ||
      sinceVersion < this.fullResyncVersion ||
      this.currentVersion - sinceVersion > MAX_TRACKED_OWNER_CHANGES
    ) {
      return null
    }
    if (this.currentVersion - sinceVersion === 1) {
      const worktreeId = this.changeLog[sinceVersion % MAX_TRACKED_OWNER_CHANGES]
      return worktreeId === undefined ? EMPTY_WORKTREE_IDS : [worktreeId]
    }
    const changed = new Set<string>()
    for (let version = sinceVersion; version < this.currentVersion; version += 1) {
      const worktreeId = this.changeLog[version % MAX_TRACKED_OWNER_CHANGES]
      if (worktreeId !== undefined) {
        changed.add(worktreeId)
      }
    }
    return changed
  }
}
