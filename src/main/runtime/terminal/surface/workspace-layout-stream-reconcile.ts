// Reconcile canonical and remote layout projections and deliver gapless records frames.

import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { WindowOwnershipService } from '../../window-ownership/window-ownership'
import type { WorkspaceIdentity } from '../../../../shared/window-ownership/window-claims'
import type * as PaneStartStatuses from './pane-start-statuses'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { isLayoutCacheOracleError } from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import type { ReverseIndexedMap } from '../../../../shared/collections/reverse-indexed-map'
import type { PublishedWorkspaceLayout } from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import {
  RemoteLayoutSubscriptionPool,
  type LayoutStreamSubscription
} from './remote-layout-subscription-pool'
import type { RemotePaneHandleResolver, RemoteGroupIds } from './remote-pane-handles'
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
  epoch: string
  shown: ReverseIndexedMap<string, ShownLayout, string>
  projection: WorkspaceLayoutProjection
  sources: LiveFactSources
  windowPool: WindowLayoutSubscriptionPool
  remotePool: RemoteLayoutSubscriptionPool
  localCount: number
  nextSeq: () => number
  deliverLocal: LayoutListener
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
  const { removed, changed, closedTabs } = updateShownLayouts(shown, projected.published, sources, {
    liveRefs: args.liveRefs,
    reprojected: reproject,
    recheckAll,
    changedKeys: projected.changedKeys,
    diffCloses: args.windowPool.size > 0
  })
  // Send incremental record deltas for changed workspaces.
  if (args.localCount + remotePool.size === 0) {
    notifyLayoutStreamState(shown, fresh, `${phase}-initial`)
    return
  }
  const workspaces = diffShownWorkspaceChanges(removed, changed)
  const publish = (
    remoteWorkspaces: ReturnType<RemoteLayoutSubscriptionPool['projectChanges']>
  ) => {
    // A close can change only window-private records; the frame still carries it to the windows.
    const closes = closedTabs.size > 0 ? closedTabs : undefined
    if (workspaces.length === 0 && remoteWorkspaces.length === 0 && !closes) {
      notifyLayoutStreamState(shown, fresh, `${phase}-empty`)
      return
    }
    const seq = nextSeq()
    if (args.localCount > 0) {
      const frame = { type: 'records' as const, epoch, seq, workspaces }
      deliverLocal(frame, closes)
      if (workspaces.length > 0) {
        notifyLayoutStreamState(shown, fresh, `${phase}-frame`, frame, before, !reproject)
      }
    }
    remotePool.deliver(seq, remoteWorkspaces)
  }
  let remoteWorkspaces: ReturnType<RemoteLayoutSubscriptionPool['projectChanges']>
  try {
    remoteWorkspaces = remotePool.projectChanges(
      removed,
      changed.keys(),
      args.remoteDirty,
      recheckAll,
      phase
    )
  } catch (error) {
    // Local shown state already advanced. Deliver it even when remote projection fails.
    publish([])
    if (reproject) {
      args.windowPool.flushPendingEditorDrafts()
    }
    throw error
  }
  publish(remoteWorkspaces)
}

/** Flush either a projection/live-title reconcile or a remote-handle-only pass, returning whether recheckAll must arm. */
export function runLayoutStreamFlushPass(args: {
  reproject: boolean
  hasStateWatcher: boolean
  liveRefs: ReadonlySet<string>
  remoteDirty: { refs: ReadonlySet<string>; recheckAll: boolean }
  recheckAll: boolean
  epoch: string
  shown: ReverseIndexedMap<string, ShownLayout, string>
  projection: WorkspaceLayoutProjection
  sources: LiveFactSources
  windowPool: WindowLayoutSubscriptionPool
  remotePool: RemoteLayoutSubscriptionPool
  localCount: number
  nextSeq: () => number
  deliverLocal: LayoutListener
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
    args.remotePool.invalidate()
    return true
  }
}

export function buildLocalLayoutSubscription(args: {
  shown: ReadonlyMap<string, ShownLayout>
  seq: number
  epoch: string
  listeners: Set<LayoutListener>
  listener: LayoutListener
  onEmpty: () => void
}): LayoutStreamSubscription {
  return {
    snapshot: [...args.shown].map(([key, { layout }]) => ({ key, layout })),
    seq: args.seq,
    epoch: args.epoch,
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
  refreshRetainedSourceExclusions?: (
    invalidate: (hostId: WorkspaceSessionPartitionId) => void
  ) => void
  remoteTerminalHandle?: RemotePaneHandleResolver
  remoteGroupIds?: RemoteGroupIds
  isQuitting?: () => boolean
}

export function remoteSources(
  owner: {
    windowOwnership: WindowOwnershipService
    resolveWorkspaceIdentity(key: string): WorkspaceIdentity
  },
  remoteTerminalHandle: RemotePaneHandleResolver
) {
  return {
    remoteTerminalHandle,
    remoteGroupIds: (key: string) =>
      owner.windowOwnership.groups.remoteView(owner.resolveWorkspaceIdentity(key))?.groupIds
  }
}

export function createLayoutStreamPools(args: {
  epoch: string
  shown: ReverseIndexedMap<string, ShownLayout, string>
  projection: WorkspaceLayoutProjection
  store: () => ProjectionStore | null
  homeHostId: (key: string) => WorkspaceSessionPartitionId | null
  remoteTerminalHandle?: RemotePaneHandleResolver
  remoteGroupIds?: RemoteGroupIds
  logFailure: (what: string, error: unknown) => void
}): {
  windowPool: WindowLayoutSubscriptionPool
  remotePool: RemoteLayoutSubscriptionPool
} {
  return {
    windowPool: new WindowLayoutSubscriptionPool({
      epoch: args.epoch,
      getShownLayout: (key) => args.shown.get(key)?.layout,
      getClosedTerminalTabs: (key) => args.shown.get(key)?.projected.closedTerminalTabs,
      getWorkspaceEditorDrafts: (key) => args.projection.editorDraftsOf(key),
      browserHydrationSource: { projection: args.projection, store: args.store },
      homeHostId: args.homeHostId,
      logFailure: args.logFailure
    }),
    remotePool: new RemoteLayoutSubscriptionPool({
      epoch: args.epoch,
      resolver: args.remoteTerminalHandle,
      groupIds: args.remoteGroupIds,
      getShownLayout: (key) => args.shown.get(key)?.layout,
      shownEntries: () => args.shown,
      keysForRef: (ref) => args.shown.keysFor(ref),
      logFailure: args.logFailure
    })
  }
}
