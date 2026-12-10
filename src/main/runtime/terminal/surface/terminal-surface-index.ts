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
  applyIncrementalSurfaceUpdate,
  type IncrementalSurfaceState
} from './terminal-surface-incremental'
import {
  projectWholePartitionSurfaces,
  SurfaceRevisionLog
} from './terminal-surface-whole-projection'
import { verifyTerminalSurfaceIndexResult } from './terminal-surface-oracle'
import {
  buildPartitionRoutes,
  resolveHomeHost,
  serializeWholeSurfaces,
  startSurfaceWatchers,
  worktreeRoutingChanged,
  type TerminalSurfaceIndexDeps
} from './terminal-surface-routing'

export { terminalHoldsPane, type BoundTerminal }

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
  private current: MainTerminalSurfaces | null = null
  private currentJson = ''
  /** The loaded partitions `current` was projected from: the projection's own cached objects. */
  private projectedFrom: (LoadedWorkspaceLayoutRead | null)[] = []
  private projectedHostIds: WorkspaceSessionPartitionId[] = []
  private projectedHomes: ReadonlyMap<string, WorkspaceSessionPartitionId | null> = new Map()
  private projectedTitles: boolean | null = null
  private projectedListingToken: unknown = undefined
  /** Workspace key → its home partition, as of the last projection. */
  private routes = new Map<string, WorkspaceSessionPartitionId | null>()
  /** Worktree id → the first workspace its home partition holds for it in the last projection. */
  private projectedWorkspaces = new Map<string, ProjectedWorkspace>()
  /** Worktree id → partition index in `projectedFrom`, so untouched entries read current desktopView/facts. */
  private projectedPartitionByWorktree = new Map<string, number>()
  private routesStale = true
  private readonly workspaceSurfaces = ORCA_LAYOUT_OWNER_IS_MAIN
    ? new WorkspaceSurfaceCache()
    : null
  /** The per-workspace shares and key/tab ownership indexes `current` was assembled from. */
  private incremental: IncrementalSurfaceState | null = null
  private readonly revisions = ORCA_LAYOUT_OWNER_IS_MAIN ? new SurfaceRevisionLog() : null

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
    if (!this.current || !this.hasStateWatcher || !worktreeIds || this.routes.size === 0) {
      this.routesStale = true
      return true
    }
    if (this.routesStale) {
      return true
    }
    const changed = worktreeRoutingChanged({
      worktreeIds,
      hostIds: this.deps.hostIds(),
      projectedHostIds: this.projectedHostIds,
      listingToken: this.deps.routeListingToken?.(),
      projectedListingToken: this.projectedListingToken,
      routes: this.routes,
      homeOf: (key) => this.homeOf(key)
    })
    if (changed) {
      this.routesStale = true
    }
    return changed
  }

  /** Main's surfaces now: re-projected only when a partition the projection holds was rewritten. */
  surfaces(): MainTerminalSurfaces {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return { tabs: [], leaves: [], worktreeIds: new Set(), paneFacts: new Map() }
    }
    const hostIds = this.deps.hostIds()
    const loaded = hostIds.map((hostId) => this.deps.reads()?.readPartition(hostId) ?? null)
    const result = this.computeSurfaces(hostIds, loaded)
    if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
      verifyTerminalSurfaceIndexResult(
        result,
        this.projectedWorkspaces,
        this.routes,
        hostIds,
        loaded,
        (key) => this.homeOf(key),
        (hosts, parts, routes) =>
          projectWholePartitionSurfaces(hosts, parts, routes, this.deps.generatedTitlesEnabled())
      )
    }
    return result
  }

  /** Current projection revision for incremental row refreshes. */
  revisionNow(): number {
    return this.revisions?.now() ?? 0
  }

  /** Worktree ids touched by incremental reloads since `sinceRevision`; null when a full refresh is required. */
  changedWorktreesSince(sinceRevision: number): ReadonlySet<string> | null {
    return this.revisions?.changedSince(sinceRevision) ?? null
  }

  private computeSurfaces(
    hostIds: readonly WorkspaceSessionPartitionId[],
    loaded: readonly (LoadedWorkspaceLayoutRead | null)[]
  ): MainTerminalSurfaces {
    const listingToken = this.deps.routeListingToken?.()
    if (listingToken !== this.projectedListingToken) {
      this.routesStale = true
    }
    const samePartitions =
      loaded.length === this.projectedFrom.length &&
      loaded.every((partition, index) => partition === this.projectedFrom[index])
    // The titles setting changes tab titles with no write, so it keys the cache too.
    const titles = this.deps.generatedTitlesEnabled()
    let routesRebuilt = false
    let routesUnchanged = true
    if (this.routesStale) {
      recordLayoutFallback('surface_index.routes_rebuild')
      // Routing is read per workspace only here, as the layout stream reads it per write.
      this.routes = buildPartitionRoutes(loaded, (key) => this.homeOf(key))
      this.routesStale = false
      this.projectedListingToken = listingToken
      routesRebuilt = true
      routesUnchanged = sameRoutes(this.routes, this.projectedHomes)
    }
    if (this.current && samePartitions && routesUnchanged && titles === this.projectedTitles) {
      return this.current
    }
    if (
      ORCA_LAYOUT_OWNER_IS_MAIN &&
      this.workspaceSurfaces &&
      this.current &&
      this.incremental &&
      routesUnchanged &&
      titles === this.projectedTitles
    ) {
      const updated = applyIncrementalSurfaceUpdate({
        hostIds,
        loaded,
        titles,
        projectedFrom: this.projectedFrom,
        projectedHostIds: this.projectedHostIds,
        routes: this.routes,
        projectedWorkspaces: this.projectedWorkspaces,
        projectedPartitionByWorktree: this.projectedPartitionByWorktree,
        workspaceSurfaces: this.workspaceSurfaces,
        state: this.incremental,
        current: this.current,
        homeOf: (key) => this.homeOf(key)
      })
      if (updated) {
        this.projectedFrom = [...loaded]
        if (updated.routes) {
          this.routes = updated.routes
        }
        this.projectedHomes = this.routes
        this.incremental.shareIndexByKey = updated.shareIndexByKey
        this.incremental.spillIndexByKey = updated.spillIndexByKey
        if (updated.current !== this.current) {
          this.current = updated.current
          this.incremental.assembledFrom = updated.assembledFrom
          this.currentJson = ''
        }
        this.revisions?.recordIncremental(updated.changedWorktreeIds)
        return this.current
      }
    }
    if (!routesRebuilt) {
      recordLayoutFallback('surface_index.routes_rebuild')
      this.routes = buildPartitionRoutes(loaded, (key) => this.homeOf(key))
      this.projectedListingToken = listingToken
    }
    recordLayoutFallback('surface_index.full_shares_rebuild')
    this.projectedTitles = titles
    this.projectedFrom = [...loaded]
    this.projectedHostIds = [...hostIds]
    this.projectedHomes = this.routes
    this.projectedWorkspaces = projectedWorkspacesByWorktree(loaded, hostIds, this.routes)
    this.projectedPartitionByWorktree = projectedPartitionsByWorktree(loaded, hostIds, this.routes)
    this.revisions?.recordFull()
    const sharesResult =
      this.workspaceSurfaces?.sharesWithIndex(hostIds, loaded, this.routes, titles) ?? null
    if (sharesResult) {
      const previousShares = this.incremental?.assembledFrom ?? null
      this.incremental = sharesResult
      if (!this.current || !sameItems(previousShares, sharesResult.assembledFrom)) {
        this.current = assembleWorkspaceSurfaces(sharesResult.assembledFrom)
        this.currentJson = ''
      }
      return this.current
    }
    this.incremental = null
    recordLayoutFallback('surface_index.whole_projection_fallback')
    const next = projectWholePartitionSurfaces(hostIds, loaded, this.routes, titles)
    // The workspaces count too: one that holds no terminal is still main's.
    const json = serializeWholeSurfaces(next)
    // The same object when nothing changed, so a write that moves no pane installs nothing.
    if (!this.current || json !== this.currentJson) {
      this.current = next
      this.currentJson = json
    }
    return this.current
  }

  /** Saved rows from their owning partition, with or without a window or main surface graph. */
  sessionTabsOf(worktreeId: string): ProjectedSessionTabs | null {
    const { savedSession, cacheOwner } = this.deps
    return savedSessionTabsOf(worktreeId, (key) => this.homeOf(key), savedSession, cacheOwner?.())
  }

  /** A workspace main owned at the last projection. */
  lastOwnedProjectionOf(worktreeId: string): ProjectedWorkspace | undefined {
    const found = this.current?.worktreeIds.has(worktreeId)
      ? this.projectedWorkspaces.get(worktreeId)
      : undefined
    const p = found
      ? this.projectedFrom[this.projectedPartitionByWorktree.get(worktreeId) ?? -1]
      : undefined
    return found && p && (found.desktopView !== p.desktopView || found.facts !== p.facts)
      ? { ...found, desktopView: p.desktopView, facts: p.facts }
      : found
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
