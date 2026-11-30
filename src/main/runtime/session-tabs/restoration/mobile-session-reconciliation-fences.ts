import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type {
  RuntimeMobileSessionTabsPublication,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  headlessMobileSnapshotContentUnchanged,
  mobileSnapshotInventoryOnlyChanged
} from '../publication/mobile-session-snapshot-equality'

export type RemovedWorktreeFence = {
  removedPublicationEpoch?: string
  rejectedPublication?: boolean
}

export function filterRemovedMobileSessionSnapshots(args: {
  snapshots: RuntimeMobileSessionTabsPublication[]
  removedWorktreeIds: Map<string, RemovedWorktreeFence>
  rendererGeneration: string | null | undefined
  getWorktreeInstanceId: (worktreeId: string) => string | undefined
}): {
  acceptedSnapshots: RuntimeMobileSessionTabsPublication[]
  blockedRecreatedWorktreeIds: Set<string>
} {
  const blockedRecreatedWorktreeIds = new Set<string>()
  if (args.removedWorktreeIds.size === 0) {
    return { acceptedSnapshots: args.snapshots, blockedRecreatedWorktreeIds }
  }
  const acceptedSnapshots = args.snapshots.filter((snapshot) => {
    const fence = args.removedWorktreeIds.get(snapshot.worktree)
    if (!fence) {
      return true
    }
    const reject = (): false => {
      blockedRecreatedWorktreeIds.add(snapshot.worktree)
      fence.rejectedPublication = true
      return false
    }
    const currentInstanceId = args.getWorktreeInstanceId(snapshot.worktree)
    if (currentInstanceId === undefined) {
      return reject()
    }
    if (snapshot.worktreeInstanceId !== undefined) {
      if (snapshot.worktreeInstanceId !== currentInstanceId) {
        return reject()
      }
      args.removedWorktreeIds.delete(snapshot.worktree)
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

export function reconcileUnchangedMobileSessionWorktrees(args: {
  unchangedWorktreeIds: readonly string[] | undefined
  incomingWorktreeIds: ReadonlySet<string>
  nextWorktrees: Set<string>
  resyncWorktreeIds: Set<string>
  removedWorktreeIds: ReadonlyMap<string, RemovedWorktreeFence>
  getExisting: (worktreeId: string) => RuntimeMobileSessionTabsSnapshot | undefined
  getAccepted: (
    worktreeId: string
  ) =>
    | {
        publicationEpoch: string
        rendererTabCount: number
        rendererTabIdentityKeys: ReadonlySet<string>
      }
    | undefined
  hasStalePreservedTab: (
    existing: RuntimeMobileSessionTabsSnapshot,
    keys: ReadonlySet<string>
  ) => boolean
  clearAccepted: (worktreeId: string) => void
}): void {
  for (const worktreeId of args.unchangedWorktreeIds ?? []) {
    const existing = args.getExisting(worktreeId)
    const accepted = args.getAccepted(worktreeId)
    if (existing) {
      args.nextWorktrees.add(worktreeId)
    }
    if (!existing && args.removedWorktreeIds.get(worktreeId)?.rejectedPublication) {
      args.nextWorktrees.add(worktreeId)
      continue
    }
    if (
      existing &&
      accepted &&
      (existing.publicationEpoch === accepted.publicationEpoch ||
        existing.publicationEpoch.startsWith(`${accepted.publicationEpoch}:headless-merge:`)) &&
      existing.tabs.length >= accepted.rendererTabCount &&
      (existing.tabs.length === accepted.rendererTabCount ||
        !args.hasStalePreservedTab(existing, accepted.rendererTabIdentityKeys))
    ) {
      continue
    }
    if (!args.incomingWorktreeIds.has(worktreeId)) {
      args.resyncWorktreeIds.add(worktreeId)
    }
    args.clearAccepted(worktreeId)
  }
}

export function reconcileAbsentMobileSessionWorktrees(args: {
  snapshotsByWorktree: Iterable<[string, RuntimeMobileSessionTabsSnapshot]>
  nextWorktrees: Set<string>
  buildPreserved: (
    existing: RuntimeMobileSessionTabsSnapshot
  ) => RuntimeMobileSessionTabsSnapshot | null
  storePreserved: (worktreeId: string, preserved: RuntimeMobileSessionTabsSnapshot) => void
  clearAccepted: (worktreeId: string) => void
  removeWorktree: (worktreeId: string) => void
}): void {
  const absentWorktrees: [string, RuntimeMobileSessionTabsSnapshot][] = []
  for (const [worktreeId, existing] of args.snapshotsByWorktree) {
    if (!args.nextWorktrees.has(worktreeId)) {
      absentWorktrees.push([worktreeId, existing])
    }
  }
  for (const [worktreeId, existing] of absentWorktrees) {
    const preserved = args.buildPreserved(existing)
    if (preserved) {
      const preservedIsNoOp =
        preserved.publicationEpoch === existing.publicationEpoch &&
        preserved.tabs.length === existing.tabs.length &&
        preserved.tabs.every((tab, index) => tab === existing.tabs[index]) &&
        headlessMobileSnapshotContentUnchanged(existing, preserved)
      if (!preservedIsNoOp) {
        args.storePreserved(worktreeId, preserved)
      }
      args.clearAccepted(worktreeId)
      args.nextWorktrees.add(worktreeId)
    } else {
      args.removeWorktree(worktreeId)
    }
  }
}

export function collectChangedMobileWorktreeIds(
  before: ReadonlyMap<string, RuntimeMobileSessionTabsSnapshot>,
  after: ReadonlyMap<string, RuntimeMobileSessionTabsSnapshot>,
  precomputedChangedResolved: ReadonlySet<string>,
  changedWorktreeIds: Set<string>
): void {
  if (before.size === 0) {
    for (const worktreeId of after.keys()) {
      changedWorktreeIds.add(worktreeId)
    }
    return
  }
  for (const [worktreeId, snapshot] of after) {
    if (precomputedChangedResolved.has(worktreeId)) {
      continue
    }
    const previous = before.get(worktreeId)
    if (
      previous !== snapshot &&
      (!previous || !mobileSnapshotInventoryOnlyChanged(previous, snapshot))
    ) {
      changedWorktreeIds.add(worktreeId)
    }
  }
}

export type AcceptedRendererMobileSnapshotEntry = {
  publicationEpoch: string
  rendererVersion: number
  rendererTabCount: number
  rendererTabIdentityKeys: ReadonlySet<string>
  worktreeInstanceId?: string
  browserPageInventory?: RuntimeMobileSessionTabsSnapshot['browserPageInventory']
  titlePublisher?: {
    windowId: number
    rendererGeneration: string
    surfaceIds: Set<string>
  }
}

export function collectHydrationTargetsForSync(
  baseTargets: Iterable<[string, WorkspaceSessionState | null]>,
  acceptedSnapshots: readonly RuntimeMobileSessionTabsPublication[],
  hasOffscreenBrowserBackend: boolean
): Map<string, WorkspaceSessionState | null> {
  const targets = new Map<string, WorkspaceSessionState | null>(baseTargets)
  if (hasOffscreenBrowserBackend) {
    for (const snapshot of acceptedSnapshots) {
      if (!targets.has(snapshot.worktree)) {
        targets.set(snapshot.worktree, null)
      }
    }
  }
  return targets
}

export function buildAcceptedRendererMobileSnapshot(args: {
  publicationEpoch: string
  rendererVersion: number
  rendererTabCount: number
  rendererTabIdentityKeys: readonly string[]
  worktreeInstanceId?: string
  browserPageInventory?: RuntimeMobileSessionTabsSnapshot['browserPageInventory']
  includeTitlePublisher: boolean
  authoritativeWindowId: number | null
  rendererGeneration: string | null | undefined
  titlePublisherSurfaceIds: readonly string[]
}): AcceptedRendererMobileSnapshotEntry {
  return {
    publicationEpoch: args.publicationEpoch,
    rendererVersion: args.rendererVersion,
    rendererTabCount: args.rendererTabCount,
    rendererTabIdentityKeys: new Set(args.rendererTabIdentityKeys),
    ...(args.worktreeInstanceId !== undefined
      ? { worktreeInstanceId: args.worktreeInstanceId }
      : {}),
    ...(args.browserPageInventory !== undefined
      ? { browserPageInventory: args.browserPageInventory }
      : {}),
    ...(args.includeTitlePublisher
      ? {
          titlePublisher: {
            windowId: args.authoritativeWindowId!,
            rendererGeneration: args.rendererGeneration!,
            surfaceIds: new Set(args.titlePublisherSurfaceIds)
          }
        }
      : {})
  }
}
