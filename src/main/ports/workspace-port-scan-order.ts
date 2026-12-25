/** Only overlapping reads need ordering. Retire their workspace IDs as soon as the last read ends. */
export class WorkspacePortScanOrder {
  private sequence = 0
  private active = 0
  private cleared = 0
  private lastFullScan = 0
  private readonly removed = new Map<string, number>()
  private readonly applied = new Map<string, number>()

  forgetWorktree(id: string): void {
    if (this.active) {
      this.removed.set(id, ++this.sequence)
    }
  }

  clear(): void {
    this.cleared = ++this.sequence
    this.removed.clear()
    this.applied.clear()
  }

  begin() {
    const sequence = ++this.sequence
    this.active++
    const wasRemoved = (id: string): boolean =>
      sequence < this.cleared || sequence < (this.removed.get(id) ?? 0)
    const isCurrent = (id: string): boolean =>
      !wasRemoved(id) && sequence >= this.lastFullScan && sequence >= (this.applied.get(id) ?? 0)
    return {
      wasRemoved,
      isCurrent,
      apply: (scope: Iterable<string> | 'all'): void => {
        if (this.active < 2 || sequence < this.cleared || sequence < this.lastFullScan) {
          return
        }
        if (scope === 'all') {
          this.lastFullScan = sequence
        } else {
          for (const id of scope) {
            if (isCurrent(id)) {
              this.applied.set(id, sequence)
            }
          }
        }
      },
      release: (): void => {
        if (--this.active === 0) {
          this.removed.clear()
          this.applied.clear()
        }
      }
    }
  }
}
