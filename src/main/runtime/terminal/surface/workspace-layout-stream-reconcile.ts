// Reconcile canonical and remote layout projections and deliver gapless records frames.

import type { ReverseIndexedMap } from '../../../../shared/collections/reverse-indexed-map'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { PublishedWorkspaceLayout } from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutStreamEvent } from '../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import type { RemoteLayoutSubscriptionPool } from './remote-layout-subscription-pool'
import {
  diffShownWorkspaceChanges,
  laidLayout,
  updateShownLayouts,
  type LiveFactSources,
  type ShownLayout
} from './shown-workspace-layouts'
import { captureObservedShown, notifyLayoutStreamState } from './workspace-layout-frame-observer'
import type { WorkspaceLayoutProjection } from './workspace-layout-projection'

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
