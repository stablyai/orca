// Tracks PTY ids dirtied since the last incremental graph compose or install (`null` = full bound-leaf check).

export class DirtyPtyTracker {
  private dirty: Set<string> | null
  private readonly enabled: boolean

  constructor(enabled: boolean) {
    this.enabled = enabled
    this.dirty = enabled ? new Set() : null
  }

  /** Record a dirty PTY id, or `null` to force a full bound-leaf check on the next drain. */
  mark = (ptyId: string | null): void => {
    if (!this.enabled) {
      return
    }
    if (ptyId === null) {
      this.dirty = null
    } else if (this.dirty !== null) {
      this.dirty.add(ptyId)
    }
  }

  /** Force a full bound-leaf check on the next drain. */
  markAll(): void {
    this.dirty = null
  }

  /** Clear tracked dirty PTYs after a full recompute/install begins. */
  reset(): void {
    this.dirty = this.enabled ? new Set() : null
  }

  /** Return and reset dirty PTYs since the previous drain (`null` means check all bound leaves). */
  take(): ReadonlySet<string> | null {
    if (!this.enabled) {
      return null
    }
    const taken = this.dirty
    this.dirty = new Set()
    return taken
  }
}
