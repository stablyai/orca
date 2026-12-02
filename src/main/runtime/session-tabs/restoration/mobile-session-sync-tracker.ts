import {
  HEADLESS_RUNTIME_WINDOW_ID,
  type RuntimeMobileSessionTabsPublication,
  type RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  headlessMobileSnapshotContentUnchanged,
  mobileSnapshotInventoryOnlyChanged
} from '../publication/mobile-session-snapshot-equality'

export function buildRendererTitlePublisher(
  authoritativeWindowId: number | null,
  rendererGeneration: string | null | undefined,
  published: RuntimeMobileSessionTabsPublication | undefined
): { windowId: number; rendererGeneration: string; surfaceIds: Set<string> } | undefined {
  if (
    authoritativeWindowId === null ||
    authoritativeWindowId === HEADLESS_RUNTIME_WINDOW_ID ||
    typeof rendererGeneration !== 'string'
  ) {
    return undefined
  }
  // Main's merge can add rows the window never published or resolved.
  return {
    windowId: authoritativeWindowId,
    rendererGeneration,
    surfaceIds: new Set(
      published?.tabs.flatMap((tab) =>
        tab.type === 'terminal' && tab.resolvesSessionTitle ? [tab.id] : []
      ) ?? []
    )
  }
}

export function isPreservedMobileSnapshotNoOp(
  existing: RuntimeMobileSessionTabsSnapshot,
  preserved: RuntimeMobileSessionTabsSnapshot
): boolean {
  return (
    preserved.publicationEpoch === existing.publicationEpoch &&
    preserved.tabs.length === existing.tabs.length &&
    preserved.tabs.every((tab, index) => tab === existing.tabs[index]) &&
    headlessMobileSnapshotContentUnchanged(existing, preserved)
  )
}

/** Lazily index published snapshots by worktree (first-wins) to avoid O(N^2) linear scans during sync. */
export function createPublishedSnapshotLookup(
  publishedSnapshots: readonly RuntimeMobileSessionTabsPublication[] | undefined
): (worktreeId: string) => RuntimeMobileSessionTabsPublication | undefined {
  let byWorktree: Map<string, RuntimeMobileSessionTabsPublication> | undefined
  return (worktreeId) => {
    if (!publishedSnapshots) {
      return undefined
    }
    if (!byWorktree) {
      byWorktree = new Map()
      for (const published of publishedSnapshots) {
        if (!byWorktree.has(published.worktree)) {
          byWorktree.set(published.worktree, published)
        }
      }
    }
    return byWorktree.get(worktreeId)
  }
}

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
