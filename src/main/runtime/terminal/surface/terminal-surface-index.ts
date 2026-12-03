// Project main-owned panes from layout, including older builds' spilled local tabs; paired-server workspaces remain window-mirrored (#18202).

import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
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
  private readonly workspaceSurfaces = ORCA_LAYOUT_OWNER_IS_MAIN
    ? new WorkspaceSurfaceCache()
    : null
  /** The per-workspace shares and key/tab ownership indexes `current` was assembled from. */
  private incremental: IncrementalSurfaceState | null = null
  private readonly revisions = ORCA_LAYOUT_OWNER_IS_MAIN ? new SurfaceRevisionLog() : null

  constructor(
    private readonly deps: {
      /** Main's one layout projection, which the layout stream publishes from. */
      reads: () => WorkspaceLayoutReads | null
      /** Every session partition the Store holds. */
      hostIds: () => readonly ExecutionHostId[]
      /** The partition that owns a workspace key; null when none does. */
      homeHostId: (key: string) => ExecutionHostId | null
      savedSession?: (hostId: ExecutionHostId) => WorkspaceSessionState | null
      cacheOwner?: () => Parameters<typeof loadChatTabLayout>[3]
      generatedTitlesEnabled: () => boolean
      /** A layout operation ended, so main's surfaces may have changed. */
      onChanged: () => void
    }
  ) {}

  /** Follows each layout operation's end, which also keeps the projection's partitions cached. */
  start(): void {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN || this.stopWatching) {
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

  /** Routing may have changed with no write (a terminal registering moves a workspace).
   *  When `keys` are given, check only those workspaces so an unchanged route avoids a full rescan. */
  invalidateRouting(keys?: Iterable<string>): void {
    if (!keys || this.routesStale || this.routes.size === 0) {
      this.routesStale = true
      return
    }
    for (const key of keys) {
      if (!this.routes.has(key) || this.homeOf(key) !== this.routes.get(key)) {
        this.routesStale = true
        return
      }
    }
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
    if (
      ORCA_LAYOUT_OWNER_IS_MAIN &&
      this.workspaceSurfaces &&
      this.current &&
      this.incremental &&
      !this.routesStale &&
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
        if (updated.current !== this.current) {
          this.current = updated.current
          this.incremental.assembledFrom = updated.assembledFrom
          this.currentJson = ''
        }
        this.revisions?.recordIncremental(updated.changedWorktreeIds)
        return this.current
      }
    }
    // Routing is read per workspace only here, as the layout stream reads it per write.
    this.routes = new Map(
      loaded.flatMap((p) => Object.keys(p?.layout.workspaces ?? {}).map((k) => [k, this.homeOf(k)]))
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
    this.revisions?.recordFull()
    const sharesResult =
      this.workspaceSurfaces?.sharesWithIndex(hostIds, loaded, this.routes, titles) ?? null
    if (sharesResult) {
      const { shares, shareIndexByKey, tabOwnerByTabId } = sharesResult
      const previousShares = this.incremental?.assembledFrom ?? null
      this.incremental = { assembledFrom: shares, shareIndexByKey, tabOwnerByTabId }
      if (!this.current || !sameItems(previousShares, shares)) {
        this.current = assembleWorkspaceSurfaces(shares)
        this.currentJson = ''
      }
      return this.current
    }
    this.incremental = null
    const next = projectWholePartitionSurfaces(hostIds, loaded, this.routes, titles)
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

  /** Saved rows from their owning partition, with or without a window or main surface graph. */
  sessionTabsOf(worktreeId: string): ProjectedSessionTabs | null {
    return savedSessionTabsOf(
      worktreeId,
      (key) => this.homeOf(key),
      this.deps.savedSession,
      this.deps.cacheOwner?.()
    )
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
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return null
    }
    const workspace = this.lastOwnedProjectionOf(worktreeId)?.workspace
    return workspace ? (resolveSessionTabRow(workspace, tabId)?.tab ?? null) : null
  }

  /** Main-owned rows from the partitions last projected: reads no session. */
  lastSessionTabsOf(
    worktreeId: string,
    reported?: ReportedWorkspaceView,
    shown?: Pick<ProjectedSessionTabs, 'tabGroups'>
  ): ProjectedSessionTabs | null {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return null
    }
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
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return null
    }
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

/** Saved rows from their owning partition, without constructing main's live surface index. */
export function savedSessionTabsOf(
  worktreeId: string,
  homeHostId: (key: string) => ExecutionHostId | null,
  savedSession?: (hostId: ExecutionHostId) => WorkspaceSessionState | null,
  cacheOwner?: Parameters<typeof loadChatTabLayout>[3]
): ProjectedSessionTabs | null {
  let hostId: ExecutionHostId | null
  try {
    hostId = homeHostId(worktreeId)
  } catch {
    return null
  }
  const session = hostId ? savedSession?.(hostId) : null
  if (!hostId || !session) {
    return null
  }
  const { loaded } = loadChatTabLayout(hostId, session, worktreeId, cacheOwner)
  const ws = loaded.layout.workspaces[worktreeId]
  return ws ? projectSessionTabs(worktreeId, ws, loaded.desktopView, loaded.facts, false) : null
}
