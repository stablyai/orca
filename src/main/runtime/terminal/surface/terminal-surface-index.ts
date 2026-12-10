// Project main-owned panes from layout, including older builds' spilled local tabs; paired-server workspaces remain window-mirrored (#18202).

import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { recordLayoutFallback } from '../../../../shared/workspace-layout/layout-fallback-counters'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type {
  RuntimeSyncedLeaf,
  RuntimeSyncedTab
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { LoadedWorkspaceLayoutRead } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import type { LayoutTab } from '../../../../shared/workspace-layout/workspace-layout-model'
import type { ReportedWorkspaceView } from '../../../../shared/workspace-layout/workspace-layout-reported-view'
import {
  projectSessionTabs,
  type ProjectedSessionTabs
} from '../../../../shared/workspace-layout/old-client/old-client-session-tabs-projection'
import { resolveSessionTabRow } from '../../../../shared/workspace-layout/old-client/old-client-session-tab-rows'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { loadChatTabLayout } from '../../session-tabs/chat/agent-session-tab-layout'
import type { ProjectedPartition } from './projected-layout-partition'
import {
  createSurfaceViewState,
  maybeVerifySurfaceIndexOracle,
  resolveSurfacesFromViews,
  tryIncrementalComputedUpdate,
  withFreshPartitionBeside
} from './terminal-surface-view-update'
import {
  projectedPartitionsByWorktree,
  projectedWorkspacesByWorktree,
  type ProjectedWorkspace
} from './projected-workspaces-by-worktree'
import {
  assembleWorkspaceSurfaces,
  sameItems,
  sessionRowInputs,
  sameRoutes,
  terminalHoldsPane,
  WorkspaceSurfaceCache,
  type BoundTerminal,
  type MainPaneFacts
} from './terminal-surface-workspaces'
import {
  projectWholePartitionSurfaces,
  SurfaceRevisionLog
} from './terminal-surface-whole-projection'
import {
  buildPartitionRoutes,
  resolveHomeHost,
  serializeWholeSurfaces,
  startSurfaceWatchers,
  worktreeRoutingChanged,
  type TerminalSurfaceIndexDeps
} from './terminal-surface-routing'

export { terminalHoldsPane, type BoundTerminal }

/** Saved rows from their owning partition, without constructing main's live surface index. */
export function savedSessionTabsOf(
  worktreeId: string,
  homeHostId: (key: string) => WorkspaceSessionPartitionId | null,
  savedSession?: (hostId: WorkspaceSessionPartitionId) => WorkspaceSessionState | null,
  cacheOwner?: Parameters<typeof loadChatTabLayout>[3]
): ProjectedSessionTabs | null {
  const hostId = resolveHomeHost(homeHostId, worktreeId)
  const session = hostId ? savedSession?.(hostId) : null
  if (!hostId || !session) {
    return null
  }
  const { loaded } = loadChatTabLayout(hostId, session, worktreeId, cacheOwner)
  const ws = loaded.layout.workspaces[worktreeId]
  return ws ? projectSessionTabs(worktreeId, ws, loaded.desktopView, loaded.facts, false) : null
}

/** Main's terminal surfaces, in the window graph's shape so the graph's readers take them as is. */
export type MainTerminalSurfaces = {
  tabs: RuntimeSyncedTab[]
  /** A pane with no mounted view has no renderer pane id: -1, as other main-made leaves. */
  leaves: RuntimeSyncedLeaf[]
  /** Every workspace main answers for, a workspace with no terminal tab included. */
  worktreeIds: ReadonlySet<string>
  /** By `tabId::leafId`: the pane's binding as published (bindingOf), its sleeping record, and
   *  the incarnation its binding was stamped with, when it was. */
  paneFacts: ReadonlyMap<string, MainPaneFacts>
}

export class TerminalSurfaceIndex {
  private stopWatching: (() => void) | null = null
  private hasStateWatcher = false
  private readonly state = createSurfaceViewState(
    ORCA_LAYOUT_OWNER_IS_MAIN ? new WorkspaceSurfaceCache() : null,
    ORCA_LAYOUT_OWNER_IS_MAIN ? new SurfaceRevisionLog() : null
  )

  constructor(private readonly deps: TerminalSurfaceIndexDeps) {}

  /** Follows each layout operation's end, which also keeps the projection's partitions cached. */
  start(): void {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN || this.stopWatching) {
      return
    }
    const { stop, hasStateWatcher } = startSurfaceWatchers(this.deps, () =>
      this.invalidateRouting()
    )
    this.hasStateWatcher = hasStateWatcher
    this.stopWatching = stop
    this.deps.onChanged()
  }

  stop(): void {
    this.stopWatching?.()
    this.stopWatching = null
    this.hasStateWatcher = false
  }

  /** Invalidate routing only if host list, listing token, or any affected workspace's home changed. */
  invalidateRouting(worktreeIds?: Iterable<string>): boolean {
    const s = this.state
    if (!s.current || !this.hasStateWatcher || !worktreeIds || s.routes.size === 0) {
      s.routesStale = true
      return true
    }
    if (s.routesStale) {
      return true
    }
    const changed = worktreeRoutingChanged({
      worktreeIds,
      hostIds: this.deps.hostIds(),
      projectedHostIds: s.projectedHostIds,
      listingToken: this.deps.routeListingToken?.(),
      projectedListingToken: s.projectedListingToken,
      routes: s.routes,
      homeOf: (key) => this.homeOf(key)
    })
    if (changed) {
      s.routesStale = true
    }
    return changed
  }

  /** Main's surfaces now: re-projected only when a partition the projection holds was rewritten. */
  surfaces(): MainTerminalSurfaces {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return { tabs: [], leaves: [], worktreeIds: new Set(), paneFacts: new Map() }
    }
    const hostIds = this.deps.hostIds()
    const reads = this.deps.reads()
    const views = reads?.readPartitionView
      ? hostIds.map((hostId) => reads.readPartitionView?.(hostId) ?? null)
      : null
    const fromViews = views
      ? resolveSurfacesFromViews({
          state: this.state,
          hostIds,
          views,
          listingToken: this.deps.routeListingToken?.(),
          titles: this.deps.generatedTitlesEnabled(),
          homeOf: (key) => this.homeOf(key)
        })
      : null
    const loaded = fromViews
      ? null
      : views
        ? views.map((v, i) => (v ? v.loaded : (reads?.readPartition(hostIds[i]!) ?? null)))
        : hostIds.map((hostId) => reads?.readPartition(hostId) ?? null)
    const result = fromViews ?? this.computeSurfaces(hostIds, loaded!, views)
    maybeVerifySurfaceIndexOracle({
      result,
      projectedWorkspaces: this.state.projectedWorkspaces,
      routes: this.state.routes,
      hostIds,
      loaded,
      views,
      reads,
      homeOf: (key) => this.homeOf(key),
      generatedTitlesEnabled: () => this.deps.generatedTitlesEnabled()
    })
    return result
  }

  /** Current projection revision for incremental row refreshes. */
  revisionNow(): number {
    return this.state.revisions?.now() ?? 0
  }

  /** Worktree ids touched by incremental reloads since `sinceRevision`; null when a full refresh is required. */
  changedWorktreesSince(sinceRevision: number): ReadonlySet<string> | null {
    return this.state.revisions?.changedSince(sinceRevision) ?? null
  }

  private computeSurfaces(
    hostIds: readonly WorkspaceSessionPartitionId[],
    loaded: readonly (LoadedWorkspaceLayoutRead | null)[],
    views: readonly (ProjectedPartition | null)[] | null = null
  ): MainTerminalSurfaces {
    const s = this.state
    const listingToken = this.deps.routeListingToken?.()
    if (listingToken !== s.projectedListingToken) {
      s.routesStale = true
    }
    const samePartitions =
      loaded.length === s.projectedFrom.length &&
      loaded.every((partition, index) => partition === s.projectedFrom[index])
    const titles = this.deps.generatedTitlesEnabled()
    let routesRebuilt = false
    let routesUnchanged = true
    if (s.routesStale) {
      recordLayoutFallback('surface_index.routes_rebuild')
      s.routes = buildPartitionRoutes(loaded, (key) => this.homeOf(key))
      s.routesStale = false
      s.projectedListingToken = listingToken
      routesRebuilt = true
      routesUnchanged = sameRoutes(s.routes, s.projectedHomes)
    }
    if (s.current && samePartitions && routesUnchanged && titles === s.projectedTitles) {
      if (views) {
        s.projectedViews = [...views]
      }
      return s.current
    }
    if (ORCA_LAYOUT_OWNER_IS_MAIN && routesUnchanged && titles === s.projectedTitles) {
      const incremental = tryIncrementalComputedUpdate({
        state: s,
        hostIds,
        loaded,
        views,
        titles,
        homeOf: (key) => this.homeOf(key)
      })
      if (incremental) {
        return incremental
      }
    }
    if (!routesRebuilt) {
      recordLayoutFallback('surface_index.routes_rebuild')
      s.routes = buildPartitionRoutes(loaded, (key) => this.homeOf(key))
      s.projectedListingToken = listingToken
    }
    recordLayoutFallback('surface_index.full_shares_rebuild')
    s.projectedTitles = titles
    s.projectedFrom = [...loaded]
    s.projectedViews = views ? [...views] : []
    s.projectedHostIds = [...hostIds]
    s.projectedHomes = s.routes
    s.projectedWorkspaces = projectedWorkspacesByWorktree(loaded, hostIds, s.routes)
    s.projectedPartitionByWorktree = projectedPartitionsByWorktree(loaded, hostIds, s.routes)
    s.revisions?.recordFull()
    const sharesResult =
      s.workspaceSurfaces?.sharesWithIndex(hostIds, loaded, s.routes, titles) ?? null
    if (sharesResult) {
      const previousShares = s.incremental?.assembledFrom ?? null
      s.incremental = sharesResult
      if (!s.current || !sameItems(previousShares, sharesResult.assembledFrom)) {
        s.current = assembleWorkspaceSurfaces(sharesResult.assembledFrom)
        s.currentJson = ''
      }
      return s.current
    }
    s.incremental = null
    recordLayoutFallback('surface_index.whole_projection_fallback')
    const next = projectWholePartitionSurfaces(hostIds, loaded, s.routes, titles)
    const json = serializeWholeSurfaces(next)
    if (!s.current || json !== s.currentJson) {
      s.current = next
      s.currentJson = json
    }
    return s.current
  }

  /** Saved rows from their owning partition, with or without a window or main surface graph. */
  sessionTabsOf(worktreeId: string): ProjectedSessionTabs | null {
    const { savedSession, cacheOwner } = this.deps
    return savedSessionTabsOf(worktreeId, (key) => this.homeOf(key), savedSession, cacheOwner?.())
  }

  /** A workspace main owned at the last projection. */
  lastOwnedProjectionOf(worktreeId: string): ProjectedWorkspace | undefined {
    const s = this.state
    const found = s.current?.worktreeIds.has(worktreeId)
      ? s.projectedWorkspaces.get(worktreeId)
      : undefined
    return withFreshPartitionBeside(
      found,
      s.projectedPartitionByWorktree.get(worktreeId) ?? -1,
      s.projectedViews,
      s.projectedFrom
    )
  }

  /** Any tab main's last owned projection holds, named by tab id or published session row id. */
  ownedTabOf(worktreeId: string, tabId: string): LayoutTab | null {
    const ws = ORCA_LAYOUT_OWNER_IS_MAIN ? this.lastOwnedProjectionOf(worktreeId)?.workspace : null
    return ws ? (resolveSessionTabRow(ws, tabId)?.tab ?? null) : null
  }

  /** Main-owned rows from the partitions last projected: reads no session. */
  lastSessionTabsOf(
    worktreeId: string,
    reported?: ReportedWorkspaceView,
    shown?: Pick<ProjectedSessionTabs, 'tabGroups'>
  ): ProjectedSessionTabs | null {
    const found = ORCA_LAYOUT_OWNER_IS_MAIN ? this.lastOwnedProjectionOf(worktreeId) : undefined
    return found
      ? projectSessionTabs(
          found.key,
          found.workspace,
          found.desktopView,
          found.facts,
          this.deps.generatedTitlesEnabled(),
          reported,
          shown
        )
      : null
  }

  /** What main's rows for the workspace are projected from (lastSessionTabsOf), as identities: equal inputs project equal rows. */
  rowInputsOf(worktreeId: string): unknown[] | null {
    const found = ORCA_LAYOUT_OWNER_IS_MAIN ? this.lastOwnedProjectionOf(worktreeId) : undefined
    return found ? sessionRowInputs(found, this.deps.generatedTitlesEnabled()) : null
  }

  private homeOf(key: string): WorkspaceSessionPartitionId | null {
    return resolveHomeHost(this.deps.homeHostId, key)
  }
}
