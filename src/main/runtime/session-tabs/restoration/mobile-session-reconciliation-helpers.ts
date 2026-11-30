import type {
  RuntimeMobileSessionTabsPublication,
  RuntimeMobileSessionTabsSnapshot,
  RuntimeRendererSyncWindowGraph,
  RuntimeSyncWindowGraph
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { withAcceptedBrowserPageInventory } from '../inventory/mobile-session-inventory-base'
import {
  collectRendererTabIdentityKeys,
  collectTitlePublisherSurfaceIds
} from './mobile-session-reconciliation-core'
import { headlessMobileSnapshotContentUnchanged } from '../publication/mobile-session-snapshot-equality'
import type { MobileSessionSnapshotsByWorktree } from '../publication/mobile-session-snapshots-by-worktree'
import {
  MOBILE_SESSION_RECONCILE_OFFLOAD_MIN_FRAMES,
  type AcceptedRendererSnapshotRecord,
  type PreparedMobileSessionTabsBatch
} from './mobile-session-reconciliation-batch'

export type RemovedWorktreeFence = {
  removedPublicationEpoch?: string
  rejectedPublication?: boolean
}

export function filterAcceptedMobileSessionSnapshots(
  snapshots: RuntimeMobileSessionTabsPublication[],
  removedFences: Map<string, RemovedWorktreeFence>,
  getWorktreeMeta: ((worktreeId: string) => { instanceId?: string } | undefined) | undefined,
  rendererGeneration: string | null | undefined,
  blockedRecreatedWorktreeIds: Set<string>
): RuntimeMobileSessionTabsPublication[] {
  if (removedFences.size === 0) {
    return snapshots
  }
  return snapshots.filter((snapshot) => {
    const fence = removedFences.get(snapshot.worktree)
    if (!fence) {
      return true
    }
    const reject = (): false => {
      blockedRecreatedWorktreeIds.add(snapshot.worktree)
      fence.rejectedPublication = true
      return false
    }
    const currentMeta = getWorktreeMeta?.(snapshot.worktree)
    if (!currentMeta) {
      return reject()
    }
    if (snapshot.worktreeInstanceId !== undefined) {
      if (snapshot.worktreeInstanceId !== currentMeta.instanceId) {
        return reject()
      }
      removedFences.delete(snapshot.worktree)
      return true
    }
    if (
      (typeof rendererGeneration === 'string' &&
        snapshot.publicationEpoch !== rendererGeneration) ||
      snapshot.publicationEpoch === fence.removedPublicationEpoch
    ) {
      return reject()
    }
    return true
  })
}

export type ReconcileAbsentWorktreesHost = {
  mobileSessionTabsByWorktree: MobileSessionSnapshotsByWorktree
  acceptedRendererMobileSnapshotByWorktree: Map<string, unknown>
  buildPreserved(
    existing: RuntimeMobileSessionTabsSnapshot
  ): RuntimeMobileSessionTabsSnapshot | null
  storeSnapshot(
    worktreeId: string,
    snapshot: RuntimeMobileSessionTabsSnapshot
  ): RuntimeMobileSessionTabsSnapshot
  removeWorktreeHeartbeat(worktreeId: string): void
  cancelScheduledChanged(worktreeId: string): void
  notifyRemoved(worktreeId: string): void
}

export function reconcileAbsentMobileSessionWorktrees(
  host: ReconcileAbsentWorktreesHost,
  nextWorktrees: Set<string>
): void {
  const absentWorktrees: [string, RuntimeMobileSessionTabsSnapshot][] = []
  for (const [worktreeId, existing] of host.mobileSessionTabsByWorktree) {
    if (!nextWorktrees.has(worktreeId)) {
      absentWorktrees.push([worktreeId, existing])
    }
  }
  for (const [worktreeId, existing] of absentWorktrees) {
    const preserved = host.buildPreserved(existing)
    if (preserved) {
      const preservedIsNoOp =
        preserved.publicationEpoch === existing.publicationEpoch &&
        preserved.tabs.length === existing.tabs.length &&
        preserved.tabs.every((tab, index) => tab === existing.tabs[index]) &&
        headlessMobileSnapshotContentUnchanged(existing, preserved)
      if (!preservedIsNoOp) {
        host.storeSnapshot(worktreeId, preserved)
      }
      host.acceptedRendererMobileSnapshotByWorktree.delete(worktreeId)
      nextWorktrees.add(worktreeId)
    } else {
      host.mobileSessionTabsByWorktree.delete(worktreeId)
      host.removeWorktreeHeartbeat(worktreeId)
      host.acceptedRendererMobileSnapshotByWorktree.delete(worktreeId)
      host.cancelScheduledChanged(worktreeId)
      host.notifyRemoved(worktreeId)
    }
  }
}

export type WindowGraphSyncGate = { pending: Promise<void> | null }

export async function runWithOffMainMobileBatch<T>(
  gateState: WindowGraphSyncGate,
  windowId: number,
  graph: RuntimeSyncWindowGraph | RuntimeRendererSyncWindowGraph,
  withMainSurfaces: (windowId: number, graph: RuntimeSyncWindowGraph) => RuntimeSyncWindowGraph,
  prepare: (
    windowId: number,
    snapshots: readonly RuntimeMobileSessionTabsPublication[] | undefined,
    publishedSnapshots: readonly RuntimeMobileSessionTabsPublication[] | undefined,
    rendererGeneration?: string | null
  ) => Promise<PreparedMobileSessionTabsBatch | undefined>,
  release: (batch: PreparedMobileSessionTabsBatch | undefined) => void,
  run: (prepared: PreparedMobileSessionTabsBatch | undefined) => Promise<T> | T
): Promise<T> {
  while (gateState.pending) {
    await gateState.pending
  }
  const shouldOffload =
    (graph.mobileSessionTabs?.length ?? 0) >= MOBILE_SESSION_RECONCILE_OFFLOAD_MIN_FRAMES
  if (!shouldOffload) {
    return run(undefined)
  }
  const gate = Promise.withResolvers<void>()
  gateState.pending = gate.promise
  let prepared: PreparedMobileSessionTabsBatch | undefined
  try {
    const rendererGenerationHint =
      windowId === HEADLESS_RUNTIME_WINDOW_ID
        ? null
        : 'rendererGeneration' in graph && typeof graph.rendererGeneration === 'string'
          ? graph.rendererGeneration
          : undefined
    const effectiveMobileTabs = ORCA_LAYOUT_OWNER_IS_MAIN
      ? withMainSurfaces(windowId, graph).mobileSessionTabs
      : graph.mobileSessionTabs
    prepared = await prepare(
      windowId,
      effectiveMobileTabs,
      graph.mobileSessionTabs,
      rendererGenerationHint
    )
    return await run(prepared)
  } finally {
    release(prepared)
    if (gateState.pending === gate.promise) {
      gateState.pending = null
    }
    gate.resolve()
  }
}

export type ReconcileSingleFrameHost = {
  authoritativeWindowId: number | null
  acceptedRendererMobileSnapshotByWorktree: Map<
    string,
    AcceptedRendererSnapshotRecord & {
      titlePublisher?: {
        windowId: number
        rendererGeneration: string
        surfaceIds: ReadonlySet<string>
      }
    }
  >
  hasStalePreservedTab(
    existing: RuntimeMobileSessionTabsSnapshot,
    keys: ReadonlySet<string>
  ): boolean
  reconcileAndFence(snapshot: RuntimeMobileSessionTabsSnapshot): RuntimeMobileSessionTabsSnapshot
  releaseRetiredTabs(
    incoming: RuntimeMobileSessionTabsSnapshot,
    existing: RuntimeMobileSessionTabsSnapshot | undefined
  ): void
  mergePreserved(
    incoming: RuntimeMobileSessionTabsSnapshot,
    existing: RuntimeMobileSessionTabsSnapshot | undefined
  ): RuntimeMobileSessionTabsSnapshot
  storeSnapshot(
    worktreeId: string,
    snapshot: RuntimeMobileSessionTabsSnapshot
  ): RuntimeMobileSessionTabsSnapshot
}

export function reconcileSingleMobileSessionFrameInProcess(
  host: ReconcileSingleFrameHost,
  frame: RuntimeMobileSessionTabsPublication,
  existing: RuntimeMobileSessionTabsSnapshot | undefined,
  resyncWorktreeIds: Set<string>,
  includeTitlePublisher: boolean,
  rendererGeneration: string | null | undefined,
  published: RuntimeMobileSessionTabsPublication | undefined
): void {
  const accepted = host.acceptedRendererMobileSnapshotByWorktree.get(frame.worktree)
  if (
    accepted &&
    accepted.publicationEpoch === frame.publicationEpoch &&
    frame.snapshotVersion <= accepted.rendererVersion &&
    !(
      existing &&
      frame.snapshotVersion === accepted.rendererVersion &&
      host.hasStalePreservedTab(existing, accepted.rendererTabIdentityKeys)
    )
  ) {
    return
  }
  const snapshot = withAcceptedBrowserPageInventory(frame, accepted)
  if (!snapshot) {
    resyncWorktreeIds.add(frame.worktree)
    host.acceptedRendererMobileSnapshotByWorktree.delete(frame.worktree)
    return
  }
  const fencedSnapshot = host.reconcileAndFence(snapshot)
  host.releaseRetiredTabs(fencedSnapshot, existing)
  const nextSnapshot = host.mergePreserved(fencedSnapshot, existing)
  const storedVersion = existing
    ? Math.max(nextSnapshot.snapshotVersion, existing.snapshotVersion + 1)
    : nextSnapshot.snapshotVersion
  host.storeSnapshot(
    snapshot.worktree,
    storedVersion === nextSnapshot.snapshotVersion
      ? nextSnapshot
      : { ...nextSnapshot, snapshotVersion: storedVersion }
  )
  host.acceptedRendererMobileSnapshotByWorktree.set(snapshot.worktree, {
    publicationEpoch: snapshot.publicationEpoch,
    rendererVersion: snapshot.snapshotVersion,
    rendererTabCount: fencedSnapshot.tabs.length,
    rendererTabIdentityKeys: new Set(collectRendererTabIdentityKeys(fencedSnapshot.tabs)),
    ...(snapshot.worktreeInstanceId !== undefined
      ? { worktreeInstanceId: snapshot.worktreeInstanceId }
      : {}),
    ...(snapshot.browserPageInventory !== undefined
      ? { browserPageInventory: snapshot.browserPageInventory }
      : {}),
    ...(includeTitlePublisher
      ? {
          titlePublisher: {
            windowId: host.authoritativeWindowId!,
            rendererGeneration: rendererGeneration!,
            surfaceIds: new Set(collectTitlePublisherSurfaceIds(published))
          }
        }
      : {})
  })
}
