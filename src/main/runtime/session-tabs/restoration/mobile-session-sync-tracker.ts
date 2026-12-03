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
import type { SessionTitlePublisher } from '../publication/session-title-publisher'

export type AcceptedRendererMobileSnapshot = {
  windowId?: number
  publicationEpoch: string
  rendererVersion: number
  rendererTabCount: number
  rendererTabIdentityKeys: ReadonlySet<string>
  titlePublisher?: SessionTitlePublisher
} & Pick<RuntimeMobileSessionTabsSnapshot, 'worktreeInstanceId' | 'browserPageInventory'>

export function isAcceptedSnapshotOwnedByOtherLiveWindow(
  acceptedByWorktree: ReadonlyMap<string, AcceptedRendererMobileSnapshot>,
  worktreeId: string,
  publisherWindowId: number | null,
  isWindowLive: (windowId: number) => boolean
): boolean {
  const accepted = acceptedByWorktree.get(worktreeId)
  return (
    accepted?.windowId !== undefined &&
    accepted.windowId !== publisherWindowId &&
    isWindowLive(accepted.windowId)
  )
}

export function buildAcceptedRendererMobileSnapshot(args: {
  publisherWindowId: number | null
  rendererGeneration: string | null | undefined
  snapshot: RuntimeMobileSessionTabsSnapshot
  fencedTabCount: number
  fencedTabIdentityKeys: ReadonlySet<string>
  publishedSnapshot: RuntimeMobileSessionTabsPublication | undefined
}): AcceptedRendererMobileSnapshot {
  const { snapshot, publisherWindowId } = args
  const titlePublisher = buildRendererTitlePublisher(
    publisherWindowId,
    args.rendererGeneration,
    args.publishedSnapshot
  )
  return {
    ...(publisherWindowId !== null ? { windowId: publisherWindowId } : {}),
    publicationEpoch: snapshot.publicationEpoch,
    rendererVersion: snapshot.snapshotVersion,
    rendererTabCount: args.fencedTabCount,
    rendererTabIdentityKeys: args.fencedTabIdentityKeys,
    ...(snapshot.worktreeInstanceId !== undefined
      ? { worktreeInstanceId: snapshot.worktreeInstanceId }
      : {}),
    ...(snapshot.browserPageInventory !== undefined
      ? { browserPageInventory: snapshot.browserPageInventory }
      : {}),
    ...(titlePublisher ? { titlePublisher } : {})
  }
}

/** True when an incoming renderer frame is already superseded by the accepted stamp. */
export function shouldSkipAcceptedRendererFrame(
  frame: Pick<RuntimeMobileSessionTabsPublication, 'publicationEpoch' | 'snapshotVersion'>,
  existing: RuntimeMobileSessionTabsSnapshot | undefined,
  accepted: AcceptedRendererMobileSnapshot | undefined,
  hasStalePreservedTab: (
    stored: RuntimeMobileSessionTabsSnapshot,
    keys: ReadonlySet<string>
  ) => boolean
): boolean {
  return Boolean(
    accepted &&
    accepted.publicationEpoch === frame.publicationEpoch &&
    frame.snapshotVersion <= accepted.rendererVersion &&
    !(
      existing &&
      frame.snapshotVersion === accepted.rendererVersion &&
      hasStalePreservedTab(existing, accepted.rendererTabIdentityKeys)
    )
  )
}

export function reconcileUnchangedMobileWorktrees(args: {
  unchangedWorktreeIds: readonly string[] | undefined
  mainWrites: (worktreeId: string) => boolean
  snapshots: ReadonlyMap<string, RuntimeMobileSessionTabsSnapshot>
  acceptedByWorktree: ReadonlyMap<string, AcceptedRendererMobileSnapshot>
  removedFences: ReadonlyMap<string, { rejectedPublication?: boolean }>
  incomingWorktreeIds: ReadonlySet<string> | null
  tracker: MobileSessionSyncTracker
  resyncWorktreeIds: Set<string>
  isOwnedByOtherLiveWindow: (worktreeId: string) => boolean
  hasStalePreservedTab: (
    stored: RuntimeMobileSessionTabsSnapshot,
    keys: ReadonlySet<string>
  ) => boolean
  deleteAccepted: (worktreeId: string) => void
}): void {
  for (const worktreeId of args.unchangedWorktreeIds ?? []) {
    if (args.mainWrites(worktreeId)) {
      continue
    }
    const existing = args.snapshots.get(worktreeId)
    const accepted = args.acceptedByWorktree.get(worktreeId)
    if (existing) {
      args.tracker.markNext(worktreeId, true)
    }
    if (!existing && args.removedFences.get(worktreeId)?.rejectedPublication) {
      args.tracker.markNext(worktreeId, false)
      continue
    }
    if (args.isOwnedByOtherLiveWindow(worktreeId)) {
      continue
    }
    if (
      acceptedSnapshotStillCurrent(existing, accepted, (stored, current) =>
        args.hasStalePreservedTab(stored, current.rendererTabIdentityKeys)
      )
    ) {
      continue
    }
    if (!args.incomingWorktreeIds?.has(worktreeId)) {
      args.resyncWorktreeIds.add(worktreeId)
    }
    args.deleteAccepted(worktreeId)
  }
}

export function evictAcceptedSnapshotsForClosedWindow(
  acceptedByWorktree: Map<string, AcceptedRendererMobileSnapshot>,
  closedWindowId: number,
  isPromotion: boolean,
  onPromotionResync: (worktreeId: string) => void
): void {
  for (const [worktreeId, accepted] of Array.from(acceptedByWorktree)) {
    if (accepted.windowId === closedWindowId || (isPromotion && accepted.windowId === undefined)) {
      acceptedByWorktree.delete(worktreeId)
      if (isPromotion) {
        onPromotionResync(worktreeId)
      }
    }
  }
}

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
