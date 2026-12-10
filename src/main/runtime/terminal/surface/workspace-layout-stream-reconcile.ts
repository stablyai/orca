// Reconcile canonical and remote layout projections and deliver gapless records frames.

import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type * as PaneStartStatuses from './pane-start-statuses'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { isLayoutCacheOracleError } from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import type { ReverseIndexedMap } from '../../../../shared/collections/reverse-indexed-map'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { PublishedWorkspaceLayout } from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutStreamEvent } from '../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import {
  RemoteLayoutSubscriptionPool,
  type LayoutStreamSubscription
} from './remote-layout-subscription-pool'
import type { RemotePaneHandleResolver } from './remote-pane-handles'
import {
  diffShownWorkspaceChanges,
  laidLayout,
  updateShownLayouts,
  type LiveFactSources,
  type ShownLayout
} from './shown-workspace-layouts'
import { captureObservedShown, notifyLayoutStreamState } from './workspace-layout-frame-observer'
import type { WorkspaceLayoutProjection, ProjectionStore } from './workspace-layout-projection'
import {
  WindowLayoutSubscriptionPool,
  type LayoutListener
} from './window-layout-subscription-pool'

export function freshStreamLayouts(
  projection: WorkspaceLayoutProjection,
  sources: LiveFactSources
): Map<string, PublishedWorkspaceLayout> {
  return new Map(
    [...projection.projectFresh()].map(([key, { layout }]) => [key, laidLayout(layout, sources)])
  )
}

export function reconcileWorkspaceLayoutStream(args: {
  reproject: boolean
  hasStateWatcher: boolean
  liveRefs: ReadonlySet<string>
  remoteDirty: { refs: ReadonlySet<string>; recheckAll: boolean }
  recheckAll: boolean
  epoch: string | undefined
  shown: ReverseIndexedMap<string, ShownLayout, string>
  projection: WorkspaceLayoutProjection
  sources: LiveFactSources
  remotePool: RemoteLayoutSubscriptionPool
  localCount: number
  nextSeq: () => number
  deliverLocal: (event: WorkspaceLayoutStreamEvent) => void
}): void {
  const {
    reproject,
    recheckAll,
    epoch,
    shown,
    projection,
    sources,
    remotePool,
    nextSeq,
    deliverLocal
  } = args
  const projected = reproject
    ? projection.projectChanged(args.hasStateWatcher)
    : { published: projection.published, changedKeys: null }
  const before = captureObservedShown(shown)
  const phase = reproject ? 'reconcile' : 'reconcile-titles'
  const fresh = () => freshStreamLayouts(projection, sources)
  const { removed, changed } = updateShownLayouts(shown, projected.published, sources, {
    liveRefs: args.liveRefs,
    reprojected: reproject,
    recheckAll,
    changedKeys: projected.changedKeys
  })
  // Switch point: a window-owned build sends each workspace whole, one frame each.
  if (!ORCA_LAYOUT_OWNER_IS_MAIN || !epoch) {
    for (const key of removed) {
      deliverLocal({ type: 'removed', key, seq: nextSeq() })
    }
    for (const [key, { current }] of changed) {
      deliverLocal({ type: 'workspace', key, layout: current.layout, seq: nextSeq() })
    }
    return
  }
  if (args.localCount + remotePool.size === 0) {
    notifyLayoutStreamState(shown, fresh, `${phase}-initial`)
    return
  }
  const workspaces = diffShownWorkspaceChanges(removed, changed)
  const remoteWorkspaces = remotePool.projectChanges(
    removed,
    changed.keys(),
    args.remoteDirty,
    recheckAll,
    phase
  )
  if (workspaces.length === 0 && remoteWorkspaces.length === 0) {
    notifyLayoutStreamState(shown, fresh, `${phase}-empty`)
    return
  }
  const seq = nextSeq()
  if (args.localCount > 0) {
    const frame = { type: 'records' as const, epoch, seq, workspaces }
    deliverLocal(frame)
    if (workspaces.length > 0) {
      notifyLayoutStreamState(shown, fresh, `${phase}-frame`, frame, before, !reproject)
    }
  }
  remotePool.deliver(seq, remoteWorkspaces)
}

/** Flush either a projection/live-title reconcile or a remote-handle-only pass, returning whether recheckAll must arm. */
export function runLayoutStreamFlushPass(args: {
  reproject: boolean
  hasStateWatcher: boolean
  liveRefs: ReadonlySet<string>
  remoteDirty: { refs: ReadonlySet<string>; recheckAll: boolean }
  recheckAll: boolean
  epoch: string | undefined
  shown: ReverseIndexedMap<string, ShownLayout, string>
  projection: WorkspaceLayoutProjection
  sources: LiveFactSources
  windowPool: WindowLayoutSubscriptionPool
  remotePool: RemoteLayoutSubscriptionPool
  localCount: number
  nextSeq: () => number
  deliverLocal: (event: WorkspaceLayoutStreamEvent) => void
  logFailure: (what: string, error: unknown) => void
}): boolean {
  if (!args.reproject && args.liveRefs.size === 0) {
    args.remotePool.flushOnly(args.remoteDirty, args.nextSeq, args.deliverLocal)
    return false
  }
  // A failed projection is logged once; it never reaches the write that notified it.
  try {
    reconcileWorkspaceLayoutStream(args)
    if (args.reproject) {
      args.windowPool.flushPendingEditorDrafts()
    }
    return false
  } catch (error) {
    if (
      (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
      isLayoutCacheOracleError(error)
    ) {
      throw error
    }
    // A partial cache update requires reprojection of every partition on the next write.
    args.projection.forgetPartitions(true)
    args.remotePool.markRecheckAll()
    args.logFailure('projection', error)
    return true
  }
}

export function buildLocalLayoutSubscription(args: {
  shown: ReadonlyMap<string, ShownLayout>
  seq: number
  epoch: string | undefined
  listeners: Set<LayoutListener>
  listener: LayoutListener
  onEmpty: () => void
}): LayoutStreamSubscription {
  return {
    snapshot: [...args.shown].map(([key, { layout }]) => ({ key, layout })),
    seq: args.seq,
    ...(args.epoch ? { epoch: args.epoch } : {}),
    unsubscribe: () => {
      if (args.listeners.delete(args.listener)) {
        args.onEmpty()
      }
    }
  }
}

export type LayoutStreamStore = ProjectionStore &
  Pick<
    RuntimeStore,
    'onWorkspaceSessionWritten' | 'onWorkspaceSessionOperationEnded' | 'onStateWritten'
  >

export type WorkspaceLayoutStreamDeps = PaneStartStatuses.PaneFactSources & {
  store: () => LayoutStreamStore | null
  homeHostId: (key: string) => WorkspaceSessionPartitionId | null
  liveTitle: (ptyId: string) => string | null
  routeListingToken?: () => unknown
  isExcludedPartition?: (hostId: WorkspaceSessionPartitionId) => boolean
  remoteTerminalHandle?: RemotePaneHandleResolver
  isQuitting?: () => boolean
}

export function createLayoutStreamPools(args: {
  epoch: string | undefined
  shown: ReverseIndexedMap<string, ShownLayout, string>
  projection: WorkspaceLayoutProjection
  store: () => ProjectionStore | null
  homeHostId: (key: string) => WorkspaceSessionPartitionId | null
  remoteTerminalHandle?: RemotePaneHandleResolver
  logFailure: (what: string, error: unknown) => void
}): {
  windowPool: WindowLayoutSubscriptionPool
  remotePool: RemoteLayoutSubscriptionPool
} {
  return {
    windowPool: new WindowLayoutSubscriptionPool({
      epoch: args.epoch,
      getShownLayout: (key) => args.shown.get(key)?.layout,
      getWorkspaceEditorDrafts: (key) => args.projection.editorDraftsOf(key),
      browserHydrationSource: { projection: args.projection, store: args.store },
      homeHostId: args.homeHostId,
      logFailure: args.logFailure
    }),
    remotePool: new RemoteLayoutSubscriptionPool({
      epoch: args.epoch,
      resolver: args.remoteTerminalHandle,
      getShownLayout: (key) => args.shown.get(key)?.layout,
      shownEntries: () => args.shown,
      keysForRef: (ref) => args.shown.keysFor(ref),
      logFailure: args.logFailure
    })
  }
}
