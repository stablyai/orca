import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { AcceptedRendererMobileSnapshot } from '../../construction/runtime-session-state-types'
import { getMobileSessionSnapshotTabIdentityKeys } from '../../session-lifecycle/projection/mobile-session-tab-merge'
import { buildRendererTitlePublisher } from './mobile-session-sync-tracker'
import { MAX_LAYOUT_CACHE_ORACLE_WORKSPACES } from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import type { MobileSessionSnapshotsByWorktree } from '../publication/mobile-session-snapshots-by-worktree'
import { isMainLayoutCacheOracleEnabled } from '../../terminal/surface/layout-cache-oracle-gate'
import { verifyNonMainSnapshotKeys } from '../../terminal/surface/graph-sync-cache-oracle'

/** Records accepted renderer stamp, tab identity keys, and title publisher for a synced worktree. */
export function buildAcceptedRendererMobileSnapshot(args: {
  snapshot: RuntimeMobileSessionTabsSnapshot
  fencedSnapshot: RuntimeMobileSessionTabsSnapshot
  authoritativeWindowId: number | null
  rendererGeneration: string | null | undefined
  publishedSnapshot: RuntimeMobileSessionTabsSnapshot | undefined
}): AcceptedRendererMobileSnapshot {
  const { snapshot, fencedSnapshot, authoritativeWindowId, rendererGeneration, publishedSnapshot } =
    args
  const titlePublisher = buildRendererTitlePublisher(
    authoritativeWindowId,
    rendererGeneration,
    publishedSnapshot
  )
  return {
    publicationEpoch: snapshot.publicationEpoch,
    rendererVersion: snapshot.snapshotVersion,
    rendererTabCount: fencedSnapshot.tabs.length,
    rendererTabIdentityKeys: new Set(
      fencedSnapshot.tabs.flatMap((tab) => getMobileSessionSnapshotTabIdentityKeys(tab))
    ),
    ...(snapshot.worktreeInstanceId !== undefined
      ? { worktreeInstanceId: snapshot.worktreeInstanceId }
      : {}),
    ...(snapshot.browserPageInventory !== undefined
      ? { browserPageInventory: snapshot.browserPageInventory }
      : {}),
    ...(titlePublisher ? { titlePublisher } : {})
  }
}

/** Retains unchanged renderer worktrees and queues resyncs for missing or stale accepted snapshots. */
export function reconcileUnchangedRendererWorktrees(args: {
  unchangedWorktreeIds: readonly string[] | undefined
  mainWrites: (worktreeId: string) => boolean
  snapshots: ReadonlyMap<string, RuntimeMobileSessionTabsSnapshot>
  acceptedByWorktree: ReadonlyMap<string, AcceptedRendererMobileSnapshot>
  removedByWorktree: ReadonlyMap<string, { rejectedPublication?: boolean }>
  incomingWorktreeIds: ReadonlySet<string> | null
  resyncWorktreeIds: Set<string>
  markNext: (worktreeId: string, existsInStore: boolean) => void
  isCurrent: (
    existing: RuntimeMobileSessionTabsSnapshot | undefined,
    accepted: AcceptedRendererMobileSnapshot | undefined
  ) => boolean
  deleteAccepted: (worktreeId: string) => void
}): void {
  const {
    unchangedWorktreeIds,
    mainWrites,
    snapshots,
    acceptedByWorktree,
    removedByWorktree,
    incomingWorktreeIds,
    resyncWorktreeIds,
    markNext,
    isCurrent,
    deleteAccepted
  } = args
  for (const worktreeId of unchangedWorktreeIds ?? []) {
    if (mainWrites(worktreeId)) {
      continue
    }
    const existing = snapshots.get(worktreeId)
    const accepted = acceptedByWorktree.get(worktreeId)
    if (existing) {
      markNext(worktreeId, true)
    }
    // Do not request republish for fenced frames; every sync would request another equally fenced frame.
    if (!existing && removedByWorktree.get(worktreeId)?.rejectedPublication) {
      markNext(worktreeId, false)
      continue
    }
    if (isCurrent(existing, accepted)) {
      continue
    }
    if (!incomingWorktreeIds?.has(worktreeId)) {
      resyncWorktreeIds.add(worktreeId)
    }
    // Clear accepted pairs before republish or the still-retained accept gate rejects its frame.
    deleteAccepted(worktreeId)
  }
}

/** Caches stored snapshot keys outside main's owned set so steady syncs avoid O(N) Set copies. */
export class NonMainSnapshotKeyCache {
  private cache: {
    snapshots: MobileSessionSnapshotsByWorktree
    owned: ReadonlySet<string>
    cursor: number
    keys: Set<string>
  } | null = null

  keysOf(
    snapshots: MobileSessionSnapshotsByWorktree,
    owned: ReadonlySet<string>
  ): ReadonlySet<string> {
    const cursor = snapshots.changeCursor
    if (this.cache && this.cache.snapshots === snapshots && this.cache.owned === owned) {
      let reusable = this.cache.cursor === cursor
      if (!reusable) {
        const dirty = snapshots.changedWorktreesSince(this.cache.cursor)
        if (dirty !== null) {
          for (const worktreeId of dirty) {
            if (!owned.has(worktreeId) && snapshots.has(worktreeId)) {
              this.cache.keys.add(worktreeId)
            } else {
              this.cache.keys.delete(worktreeId)
            }
          }
          this.cache.cursor = cursor
          reusable = true
        }
      }
      if (reusable) {
        if (
          (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
          isMainLayoutCacheOracleEnabled() &&
          snapshots.size <= MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
        ) {
          const expected = new Set<string>()
          for (const worktreeId of snapshots.keys()) {
            if (!owned.has(worktreeId)) {
              expected.add(worktreeId)
            }
          }
          verifyNonMainSnapshotKeys(this.cache.keys, expected)
        }
        return this.cache.keys
      }
    }
    const keys = new Set<string>()
    for (const worktreeId of snapshots.keys()) {
      if (!owned.has(worktreeId)) {
        keys.add(worktreeId)
      }
    }
    this.cache = { snapshots, owned, cursor, keys }
    return keys
  }

  collectUnretained(
    snapshots: MobileSessionSnapshotsByWorktree,
    owned: ReadonlySet<string>,
    retainedWorktrees: ReadonlySet<string>
  ): [string, RuntimeMobileSessionTabsSnapshot][] | null {
    const nonMain = this.keysOf(snapshots, owned)
    if (nonMain.size === 0) {
      return null
    }
    const pending: [string, RuntimeMobileSessionTabsSnapshot][] = []
    for (const worktreeId of nonMain) {
      if (!retainedWorktrees.has(worktreeId)) {
        const existing = snapshots.get(worktreeId)
        if (existing) {
          pending.push([worktreeId, existing])
        }
      }
    }
    return pending.length > 0 ? pending : null
  }
}

export function reconcileUnretainedMobileWorktrees(args: {
  unretainedEntries: readonly [string, RuntimeMobileSessionTabsSnapshot][] | null
  nextWorktrees: Set<string>
  isOwnedByOtherLiveWindow: (worktreeId: string) => boolean
  buildPreserved: (
    existing: RuntimeMobileSessionTabsSnapshot
  ) => RuntimeMobileSessionTabsSnapshot | null
  isPreservedNoOp: (
    existing: RuntimeMobileSessionTabsSnapshot,
    preserved: RuntimeMobileSessionTabsSnapshot
  ) => boolean
  recordBefore: (worktreeId: string) => void
  storeSnapshot: (worktreeId: string, snapshot: RuntimeMobileSessionTabsSnapshot) => void
  deleteAccepted: (worktreeId: string) => void
  retireWorktree: (worktreeId: string) => void
}): void {
  for (const [worktreeId, existing] of args.unretainedEntries ?? []) {
    if (args.nextWorktrees.has(worktreeId)) {
      continue
    }
    if (args.isOwnedByOtherLiveWindow(worktreeId)) {
      args.nextWorktrees.add(worktreeId)
      continue
    }
    const preserved = args.buildPreserved(existing)
    if (preserved) {
      if (!args.isPreservedNoOp(existing, preserved)) {
        args.recordBefore(worktreeId)
        args.storeSnapshot(worktreeId, preserved)
      }
      args.deleteAccepted(worktreeId)
      args.nextWorktrees.add(worktreeId)
    } else {
      args.retireWorktree(worktreeId)
    }
  }
}
