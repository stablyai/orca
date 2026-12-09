// Per-connection paired-desktop view storage with (connectionId, viewId) scoping, crashed-window pruning,
// closed-view tombstones against late in-flight reports, and a per-connection cap.

import type { ReportedWorkspaceView } from '../../../shared/workspace-layout/workspace-layout-reported-view'

export type ClientReport = {
  view: ReportedWorkspaceView
  tier: 'live' | 'refresh'
  order: number
}

type ClientViewBucket = {
  lastOrder: number
  workspaces: Map<string, ClientReport>
}

export const DEFAULT_CLIENT_VIEW_ID = 'default'
export const MAX_CLIENT_VIEWS_PER_CONNECTION = 64
const MAX_CLOSED_TOMBSTONES_PER_CONNECTION = 128

function outranks(a: ClientReport, b: ClientReport): boolean {
  return a.tier === b.tier ? a.order > b.order : a.tier === 'live'
}

export class ClientViewReports {
  private readonly byConnection = new Map<string, Map<string, ClientViewBucket>>()
  private readonly closedByConnection = new Map<string, Set<string>>()

  report(
    connectionId: string,
    activeGroupByWorkspace: Readonly<Record<string, string | null>>,
    viewByWorkspace: Readonly<Record<string, ReportedWorkspaceView>> | undefined,
    refresh: boolean,
    viewId: string,
    liveViewIds: readonly string[] | undefined,
    nextOrder: () => number
  ): { isFirst: boolean; changed: Set<string> } {
    const changed = new Set<string>()
    const closed = this.closedByConnection.get(connectionId)
    const liveIncludesView = liveViewIds !== undefined && liveViewIds.includes(viewId)
    // A late non-refresh report arriving after closed: true must not resurrect a closed window's view,
    // unless refresh or liveViewIds naming viewId confirms a reopened window reusing that key.
    if (!refresh && !liveIncludesView && closed?.has(viewId)) {
      if (liveViewIds !== undefined) {
        this.pruneMissingViews(connectionId, new Set(liveViewIds), changed)
      }
      return { isFirst: false, changed }
    }
    if (closed && (refresh || liveIncludesView)) {
      closed.delete(viewId)
      if (closed.size === 0) {
        this.closedByConnection.delete(connectionId)
      }
    }
    const existingByView = this.byConnection.get(connectionId)
    const byView = existingByView ?? new Map<string, ClientViewBucket>()
    if (!existingByView) {
      this.byConnection.set(connectionId, byView)
    }
    if (liveViewIds !== undefined) {
      const liveSet = new Set(liveViewIds)
      liveSet.add(viewId)
      this.pruneMissingViews(connectionId, liveSet, changed)
    }
    let bucket = byView.get(viewId)
    if (!bucket) {
      bucket = { lastOrder: 0, workspaces: new Map() }
      byView.set(viewId, bucket)
    }
    const workspaces = new Set([
      ...Object.keys(activeGroupByWorkspace),
      ...Object.keys(viewByWorkspace ?? {})
    ])
    for (const workspace of workspaces) {
      const previous = bucket.workspaces.get(workspace)
      const whole = viewByWorkspace?.[workspace]
      const groupId = Object.hasOwn(activeGroupByWorkspace, workspace)
        ? activeGroupByWorkspace[workspace]
        : undefined
      const base = whole ?? previous?.view ?? { activeGroupId: null }
      const view = groupId !== undefined ? { ...base, activeGroupId: groupId } : base
      const order = nextOrder()
      bucket.lastOrder = order
      // A resubscribe on the same connection re-sends its view: it keeps the rank it earned.
      bucket.workspaces.set(
        workspace,
        refresh && previous?.tier === 'live'
          ? { ...previous, view }
          : { view, tier: refresh ? 'refresh' : 'live', order }
      )
      changed.add(workspace)
    }
    if (bucket.lastOrder === 0) {
      bucket.lastOrder = nextOrder()
    }
    this.enforceCap(byView, viewId, changed)
    return { isFirst: existingByView === undefined, changed }
  }

  dropView(connectionId: string, viewId: string): string[] {
    this.recordClosedTombstone(connectionId, viewId)
    const byView = this.byConnection.get(connectionId)
    const bucket = byView?.get(viewId)
    if (!byView || !bucket) {
      return []
    }
    const reported = [...bucket.workspaces.keys()]
    byView.delete(viewId)
    if (byView.size === 0) {
      this.byConnection.delete(connectionId)
    }
    return reported
  }

  dropConnection(connectionId: string): string[] {
    this.closedByConnection.delete(connectionId)
    const byView = this.byConnection.get(connectionId)
    if (!byView) {
      return []
    }
    const reported = new Set<string>()
    for (const bucket of byView.values()) {
      for (const workspace of bucket.workspaces.keys()) {
        reported.add(workspace)
      }
    }
    this.byConnection.delete(connectionId)
    return [...reported]
  }

  bestFor(workspace: string): ClientReport | undefined {
    let best: ClientReport | undefined
    for (const byView of this.byConnection.values()) {
      for (const bucket of byView.values()) {
        const reported = bucket.workspaces.get(workspace)
        if (reported && (!best || outranks(reported, best))) {
          best = reported
        }
      }
    }
    return best
  }

  viewCountFor(connectionId: string): number {
    return this.byConnection.get(connectionId)?.size ?? 0
  }

  private pruneMissingViews(
    connectionId: string,
    liveSet: ReadonlySet<string>,
    changed: Set<string>
  ): void {
    const byView = this.byConnection.get(connectionId)
    if (!byView) {
      return
    }
    for (const [id, bucket] of byView) {
      if (!liveSet.has(id)) {
        for (const ws of bucket.workspaces.keys()) {
          changed.add(ws)
        }
        byView.delete(id)
      }
    }
  }

  private enforceCap(
    byView: Map<string, ClientViewBucket>,
    keepViewId: string,
    changed: Set<string>
  ): void {
    while (byView.size > MAX_CLIENT_VIEWS_PER_CONNECTION) {
      let oldestId: string | undefined
      let oldestOrder = Number.POSITIVE_INFINITY
      for (const [id, bucket] of byView) {
        if (id !== keepViewId && bucket.lastOrder < oldestOrder) {
          oldestOrder = bucket.lastOrder
          oldestId = id
        }
      }
      if (oldestId === undefined) {
        break
      }
      const evicted = byView.get(oldestId)
      if (evicted) {
        for (const ws of evicted.workspaces.keys()) {
          changed.add(ws)
        }
      }
      byView.delete(oldestId)
    }
  }

  private recordClosedTombstone(connectionId: string, viewId: string): void {
    let closed = this.closedByConnection.get(connectionId)
    if (!closed) {
      closed = new Set()
      this.closedByConnection.set(connectionId, closed)
    }
    closed.delete(viewId)
    closed.add(viewId)
    while (closed.size > MAX_CLOSED_TOMBSTONES_PER_CONNECTION) {
      const oldest = closed.values().next().value
      if (oldest === undefined) {
        break
      }
      closed.delete(oldest)
    }
  }
}
