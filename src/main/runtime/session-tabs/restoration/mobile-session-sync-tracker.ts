import {
  HEADLESS_RUNTIME_WINDOW_ID,
  type RuntimeMobileSessionTabsPublication,
  type RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  headlessMobileSnapshotContentUnchanged,
  mobileSnapshotInventoryOnlyChanged
} from '../publication/mobile-session-snapshot-equality'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'

export function filterAcceptedMobileSessionSnapshots(args: {
  snapshots: readonly RuntimeMobileSessionTabsPublication[]
  removedFences: Map<string, { removedPublicationEpoch?: string; rejectedPublication?: boolean }>
  getWorktreeMeta: (worktreeId: string) => { instanceId?: string } | undefined
  rendererGeneration?: string | null
}): {
  acceptedSnapshots: RuntimeMobileSessionTabsPublication[]
  blockedRecreatedWorktreeIds: Set<string>
} {
  const blockedRecreatedWorktreeIds = new Set<string>()
  const acceptedSnapshots = args.snapshots.filter((snapshot) => {
    const fence = args.removedFences.get(snapshot.worktree)
    if (!fence) {
      return true
    }
    const reject = (): false => {
      blockedRecreatedWorktreeIds.add(snapshot.worktree)
      fence.rejectedPublication = true
      return false
    }
    const currentMeta = args.getWorktreeMeta(snapshot.worktree)
    if (!currentMeta) {
      return reject()
    }
    if (snapshot.worktreeInstanceId !== undefined) {
      if (snapshot.worktreeInstanceId !== currentMeta.instanceId) {
        return reject()
      }
      args.removedFences.delete(snapshot.worktree)
      return true
    }
    if (
      (typeof args.rendererGeneration === 'string' &&
        snapshot.publicationEpoch !== args.rendererGeneration) ||
      snapshot.publicationEpoch === fence.removedPublicationEpoch
    ) {
      return reject()
    }
    return true
  })
  return { acceptedSnapshots, blockedRecreatedWorktreeIds }
}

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

type AcceptedRendererRevision = { publicationEpoch: string; rendererTabCount: number }

/** A stored snapshot still holds the renderer revision main accepted (or main's headless merge of it). */
export function acceptedSnapshotStillCurrent<Accepted extends AcceptedRendererRevision>(
  existing: RuntimeMobileSessionTabsSnapshot | undefined,
  accepted: Accepted | undefined,
  hasStalePreservedTab: (existing: RuntimeMobileSessionTabsSnapshot, accepted: Accepted) => boolean
): boolean {
  return (
    !!existing &&
    !!accepted &&
    (existing.publicationEpoch === accepted.publicationEpoch ||
      existing.publicationEpoch.startsWith(`${accepted.publicationEpoch}:headless-merge:`)) &&
    existing.tabs.length >= accepted.rendererTabCount &&
    (existing.tabs.length === accepted.rendererTabCount ||
      !hasStalePreservedTab(existing, accepted))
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

  /** Main writes the rows of the workspaces it owns; no window frame lists or drops them. */
  markMainWritten(mainWrites: (worktreeId: string) => boolean): void {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return
    }
    for (const worktreeId of this.snapshots.keys()) {
      if (mainWrites(worktreeId)) {
        this.markNext(worktreeId, true)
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
