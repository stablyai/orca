import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { mobileSnapshotInventoryOnlyChanged } from '../publication/mobile-session-snapshot-equality'

/** Tracks touched snapshots and retained-worktree counts during syncMobileSessionTabs to skip full-map scans. */
export class MobileSessionSyncTracker {
  private readonly touchedBefore = new Map<string, RuntimeMobileSessionTabsSnapshot | undefined>()
  readonly nextWorktrees = new Set<string>()
  private retainedExistingCount = 0

  constructor(private readonly snapshots: ReadonlyMap<string, RuntimeMobileSessionTabsSnapshot>) {}

  recordBefore(worktreeId: string): void {
    if (!this.touchedBefore.has(worktreeId)) {
      this.touchedBefore.set(worktreeId, this.snapshots.get(worktreeId))
    }
  }

  markNext(worktreeId: string, existsInStore: boolean): void {
    if (!this.nextWorktrees.has(worktreeId)) {
      this.nextWorktrees.add(worktreeId)
      if (existsInStore) {
        this.retainedExistingCount++
      }
    }
  }

  noteInserted(): void {
    this.retainedExistingCount++
  }

  hasUnretainedWorktrees(): boolean {
    return this.retainedExistingCount < this.snapshots.size
  }

  collectChangedWorktrees(): Set<string> {
    const changed = new Set<string>()
    for (const [worktreeId, previous] of this.touchedBefore) {
      const snapshot = this.snapshots.get(worktreeId)
      if (
        snapshot !== undefined &&
        previous !== snapshot &&
        (!previous || !mobileSnapshotInventoryOnlyChanged(previous, snapshot))
      ) {
        changed.add(worktreeId)
      }
    }
    return changed
  }
}
