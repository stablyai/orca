// Project main-owned panes from layout, including older builds' spilled local tabs; paired-server workspaces remain window-mirrored (#18202).

import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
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
import type { WorkspaceLayoutReads } from './workspace-layout-stream'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { loadChatTabLayout } from '../../session-tabs/chat/agent-session-tab-layout'
import {
  projectedPartitionsByWorktree,
  projectedWorkspacesByWorktree,
  type ProjectedWorkspace
} from './projected-workspaces-by-worktree'
import {
  assembleWorkspaceSurfaces,
  pairedRuntimeHostOfBinding,
  sameItems,
  sessionRowInputs,
  sameRoutes,
  terminalHoldsPane,
  WorkspaceSurfaceCache,
  type BoundTerminal,
  type MainPaneFacts,
  type WorkspaceSurfaces
} from './terminal-surface-workspaces'
import { applyIncrementalSurfaceUpdate } from './terminal-surface-incremental'
import {
  projectWholePartitionSurfaces,
  SurfaceRevisionLog
} from './terminal-surface-whole-projection'
import { verifyTerminalSurfaceIndexResult } from './terminal-surface-oracle'

export { pairedRuntimeHostOfBinding, terminalHoldsPane, type BoundTerminal }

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
  private current: MainTerminalSurfaces | null = null
  private currentJson = ''
  /** The loaded partitions `current` was projected from: the projection's own cached objects. */
  private projectedFrom: (LoadedWorkspaceLayoutRead | null)[] = []
  private projectedHostIds: ExecutionHostId[] = []
  private projectedHomes: ReadonlyMap<string, ExecutionHostId | null> = new Map()
  private projectedTitles: boolean | null = null
  /** Workspace key → its home partition, as of the last projection. */
  private routes = new Map<string, ExecutionHostId | null>()
  /** Worktree id → the first workspace its home partition holds for it in the last projection. */
  private projectedWorkspaces = new Map<string, ProjectedWorkspace>()
  /** Worktree id → partition index in `projectedFrom`, so untouched entries read current desktopView/facts. */
  private projectedPartitionByWorktree = new Map<string, number>()
  private routesStale = true
  private readonly workspaceSurfaces = new WorkspaceSurfaceCache()
  /** The per-workspace surfaces `current` was assembled from, when it was assembled from them. */
  private assembledFrom: readonly WorkspaceSurfaces[] | null = null
  private shareIndexByKey: Map<string, number> | null = null
  private tabOwnerByTabId: Map<string, string> | null = null
  private readonly revisions = new SurfaceRevisionLog()

  constructor(
    private readonly deps: {
      /** Main's one layout projection, which the layout stream publishes from. */
      reads: () => WorkspaceLayoutReads | null
      /** Every session partition the Store holds. */
      hostIds: () => readonly ExecutionHostId[]
      /** The partition that owns a workspace key; null when none does. */
      homeHostId: (key: string) => ExecutionHostId | null
      savedSession?: (hostId: ExecutionHostId) => WorkspaceSessionState | null
      generatedTitlesEnabled: () => boolean
      /** A layout operation ended, so main's surfaces may have changed. */
      onChanged: () => void
    }
  ) {}

  /** Follows each layout operation's end, which also keeps the projection's partitions cached. */
  start(): void {
    if (this.stopWatching) {
      return
    }
    this.stopWatching =
      this.deps.reads()?.onLayoutOperationCommitted(() => this.deps.onChanged()) ?? null
    this.deps.onChanged()
  }

  stop(): void {
    this.stopWatching?.()
    this.stopWatching = null
  }

  /** Routing may have changed with no write (a terminal registering moves a workspace). */
  invalidateRouting(): void {
    this.routesStale = true
  }

  /** Main's surfaces now: re-projected only when a partition the projection holds was rewritten. */
  surfaces(): MainTerminalSurfaces {
    const hostIds = this.deps.hostIds()
    const loaded = hostIds.map((hostId) => this.deps.reads()?.readPartition(hostId) ?? null)
    const result = this.computeSurfaces(hostIds, loaded)
    if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
      verifyTerminalSurfaceIndexResult(
        result,
        this.projectedWorkspaces,
        hostIds,
        loaded,
        (key) => this.homeOf(key),
        (hosts, parts, routes) => this.project(hosts, parts, routes)
      )
    }
    return result
  }

  /** Current projection revision for incremental row refreshes. */
  revisionNow(): number {
    return this.revisions.now()
  }

  /** Worktree ids touched by incremental reloads since `sinceRevision`; null when a full refresh is required. */
  changedWorktreesSince(sinceRevision: number): ReadonlySet<string> | null {
    return this.revisions.changedSince(sinceRevision)
  }

  private tryIncrementalUpdate(
    hostIds: readonly ExecutionHostId[],
    loaded: readonly (LoadedWorkspaceLayoutRead | null)[],
    titles: boolean
  ): MainTerminalSurfaces | null {
    if (
      !this.current ||
      !this.assembledFrom ||
      !this.shareIndexByKey ||
      !this.tabOwnerByTabId ||
      this.routesStale ||
      titles !== this.projectedTitles
    ) {
      return null
    }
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
      assembledFrom: this.assembledFrom,
      shareIndexByKey: this.shareIndexByKey,
      tabOwnerByTabId: this.tabOwnerByTabId,
      current: this.current,
      homeOf: (key) => this.homeOf(key)
    })
    if (!updated) {
      return null
    }
    this.projectedFrom = [...loaded]
    if (updated.current !== this.current) {
      this.current = updated.current
      this.assembledFrom = updated.assembledFrom
      this.currentJson = ''
    }
    this.revisions.recordIncremental(updated.changedWorktreeIds)
    return this.current
  }

  private computeSurfaces(
    hostIds: readonly ExecutionHostId[],
    loaded: readonly (LoadedWorkspaceLayoutRead | null)[]
  ): MainTerminalSurfaces {
    const samePartitions =
      loaded.length === this.projectedFrom.length &&
      loaded.every((partition, index) => partition === this.projectedFrom[index])
    // The titles setting changes tab titles with no write, so it keys the cache too.
    const titles = this.deps.generatedTitlesEnabled()
    if (this.current && samePartitions && !this.routesStale && titles === this.projectedTitles) {
      return this.current
    }
    const incremental = this.tryIncrementalUpdate(hostIds, loaded, titles)
    if (incremental) {
      return incremental
    }
    // Routing is read per workspace only here, as the layout stream reads it per write.
    this.routes = new Map(
      loaded.flatMap((partition) =>
        Object.keys(partition?.layout.workspaces ?? {}).map(
          (key) => [key, this.homeOf(key)] as const
        )
      )
    )
    this.routesStale = false
    if (
      this.current &&
      samePartitions &&
      sameRoutes(this.routes, this.projectedHomes) &&
      titles === this.projectedTitles
    ) {
      return this.current
    }
    this.projectedTitles = titles
    this.projectedFrom = [...loaded]
    this.projectedHostIds = [...hostIds]
    this.projectedHomes = this.routes
    this.projectedWorkspaces = projectedWorkspacesByWorktree(loaded, hostIds, this.routes)
    this.projectedPartitionByWorktree = projectedPartitionsByWorktree(loaded, hostIds, this.routes)
    this.revisions.recordFull()
    const assembled = this.assemble(hostIds, loaded, titles)
    if (assembled) {
      return assembled
    }
    this.assembledFrom = null
    this.shareIndexByKey = null
    this.tabOwnerByTabId = null
    const next = this.project(hostIds, loaded)
    // The workspaces count too: one that holds no terminal is still main's.
    const json = JSON.stringify([
      [...next.worktreeIds],
      next.tabs,
      next.leaves,
      [...next.paneFacts]
    ])
    // The same object when nothing changed, so a write that moves no pane installs nothing.
    if (!this.current || json !== this.currentJson) {
      this.current = next
      this.currentJson = json
    }
    return this.current
  }

  /** Main's surfaces from each workspace's cached share; null when only the whole projection is exact. */
  private assemble(
    hostIds: readonly ExecutionHostId[],
    loaded: readonly (LoadedWorkspaceLayoutRead | null)[],
    titles: boolean
  ): MainTerminalSurfaces | null {
    const result = this.workspaceSurfaces.sharesWithIndex(hostIds, loaded, this.routes, titles)
    if (!result) {
      return null
    }
    const { shares, shareIndexByKey, tabOwnerByTabId } = result
    this.shareIndexByKey = shareIndexByKey
    this.tabOwnerByTabId = tabOwnerByTabId
    if (this.current && sameItems(this.assembledFrom, shares)) {
      return this.current
    }
    this.assembledFrom = shares
    this.current = assembleWorkspaceSurfaces(shares)
    this.currentJson = ''
    return this.current
  }

  private project(
    hostIds: readonly ExecutionHostId[],
    loaded: readonly (LoadedWorkspaceLayoutRead | null)[],
    routes: ReadonlyMap<string, ExecutionHostId | null> = this.routes
  ): MainTerminalSurfaces {
    return projectWholePartitionSurfaces(
      hostIds,
      loaded,
      routes,
      this.deps.generatedTitlesEnabled()
    )
  }

  /** Saved rows from their owning partition, with or without a window or main surface graph. */
  sessionTabsOf(worktreeId: string): ProjectedSessionTabs | null {
    const hostId = this.homeOf(worktreeId)
    const session = hostId ? this.deps.savedSession?.(hostId) : null
    if (!hostId || !session) {
      return null
    }
    const { layout, desktopView, facts } = loadChatTabLayout(hostId, session, worktreeId).loaded
    const workspace = layout.workspaces[worktreeId]
    return workspace ? projectSessionTabs(worktreeId, workspace, desktopView, facts, false) : null
  }

  /** A workspace main owned at the last projection. */
  lastOwnedProjectionOf(worktreeId: string): ProjectedWorkspace | undefined {
    const found = this.current?.worktreeIds.has(worktreeId)
      ? this.projectedWorkspaces.get(worktreeId)
      : undefined
    if (!found) {
      return undefined
    }
    const partition = this.projectedFrom[this.projectedPartitionByWorktree.get(worktreeId) ?? -1]
    return partition &&
      (found.desktopView !== partition.desktopView || found.facts !== partition.facts)
      ? { ...found, desktopView: partition.desktopView, facts: partition.facts }
      : found
  }

  /** Any tab main's last owned projection holds, named by tab id or published session row id. */
  ownedTabOf(worktreeId: string, tabId: string): LayoutTab | null {
    const workspace = this.lastOwnedProjectionOf(worktreeId)?.workspace
    return workspace ? (resolveSessionTabRow(workspace, tabId)?.tab ?? null) : null
  }

  /** Main-owned rows from the partitions last projected: reads no session. */
  lastSessionTabsOf(
    worktreeId: string,
    reported?: ReportedWorkspaceView,
    shown?: Pick<ProjectedSessionTabs, 'tabGroups'>
  ): ProjectedSessionTabs | null {
    const found = this.lastOwnedProjectionOf(worktreeId)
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
    const found = this.lastOwnedProjectionOf(worktreeId)
    return found ? sessionRowInputs(found, this.deps.generatedTitlesEnabled()) : null
  }

  private homeOf(key: string): ExecutionHostId | null {
    try {
      return this.deps.homeHostId(key)
    } catch {
      // A workspace the router cannot place is not guessed: no partition answers for it.
      return null
    }
  }
}
