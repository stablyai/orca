// Project main-owned panes from layout, including older builds' spilled local tabs; paired-server workspaces remain window-mirrored (#18202).

import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type {
  RuntimeSyncedLeaf,
  RuntimeSyncedTab
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { LoadedWorkspaceLayoutRead } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import type {
  LayoutTab,
  WorkspaceLayout
} from '../../../../shared/workspace-layout/workspace-layout-model'
import type { ReportedWorkspaceView } from '../../../../shared/workspace-layout/workspace-layout-reported-view'
import {
  projectSessionTabs,
  type ProjectedSessionTabs
} from '../../../../shared/workspace-layout/old-client/old-client-session-tabs-projection'
import { resolveSessionTabRow } from '../../../../shared/workspace-layout/old-client/old-client-session-tab-rows'
import { projectRuntimeSurfaces } from '../records/runtime-leaf-record-projection'
import type { WorkspaceLayoutReads } from './workspace-layout-stream'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { loadChatTabLayout } from '../../session-tabs/chat/agent-session-tab-layout'
import {
  projectedWorkspacesByWorktree,
  type ProjectedWorkspace
} from './projected-workspaces-by-worktree'
import {
  assembleWorkspaceSurfaces,
  collectWorkspacePaneFacts,
  pairedRuntimeHostOfBinding,
  sameItems,
  sessionRowInputs,
  sameRoutes,
  spilledTerminalTab,
  terminalHoldsPane,
  toRuntimeSyncedLeaves,
  WorkspaceSurfaceCache,
  type BoundTerminal,
  type MainPaneFacts,
  type WorkspaceSurfaces
} from './terminal-surface-workspaces'
import { verifyTerminalSurfaceIndexResult } from './terminal-surface-oracle'

export { pairedRuntimeHostOfBinding, terminalHoldsPane, type BoundTerminal }

type LoadedPartition = LoadedWorkspaceLayoutRead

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
  private projectedHomes: ReadonlyMap<string, ExecutionHostId | null> = new Map()
  private projectedTitles: boolean | null = null
  /** Workspace key → its home partition, as of the last projection. */
  private routes = new Map<string, ExecutionHostId | null>()
  /** Worktree id → the first workspace its home partition holds for it in the last projection. */
  private projectedWorkspaces = new Map<string, ProjectedWorkspace>()
  private routesStale = true
  private readonly workspaceSurfaces = ORCA_LAYOUT_OWNER_IS_MAIN
    ? new WorkspaceSurfaceCache()
    : null
  /** The per-workspace surfaces `current` was assembled from, when it was assembled from them. */
  private assembledFrom: readonly WorkspaceSurfaces[] | null = null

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

  /** Routing may have changed with no write (a terminal registering moves a workspace). */
  invalidateRouting(): void {
    this.routesStale = true
  }

  /** Main's surfaces now: re-projected only when a partition the projection holds was rewritten. */
  surfaces(): MainTerminalSurfaces {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return { tabs: [], leaves: [], worktreeIds: new Set(), paneFacts: new Map() }
    }
    const hostIds = this.deps.hostIds()
    const loaded = hostIds.map((hostId) => this.deps.reads()?.readPartition(hostId) ?? null)
    const samePartitions =
      loaded.length === this.projectedFrom.length &&
      loaded.every((partition, index) => partition === this.projectedFrom[index])
    // The titles setting changes tab titles with no write, so it keys the cache too.
    const titles = this.deps.generatedTitlesEnabled()
    let result = this.current
    if (!result || !samePartitions || this.routesStale || titles !== this.projectedTitles) {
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
        !result ||
        !samePartitions ||
        !sameRoutes(this.routes, this.projectedHomes) ||
        titles !== this.projectedTitles
      ) {
        this.projectedTitles = titles
        this.projectedFrom = [...loaded]
        this.projectedHomes = this.routes
        this.projectedWorkspaces = projectedWorkspacesByWorktree(loaded, hostIds, this.routes)
        const shares = this.workspaceSurfaces?.shares(hostIds, loaded, this.routes, titles) ?? null
        if (shares) {
          if (!this.current || !sameItems(this.assembledFrom, shares)) {
            this.assembledFrom = shares
            this.current = assembleWorkspaceSurfaces(shares)
            this.currentJson = ''
          }
        } else {
          this.assembledFrom = null
          const next = projectTerminalSurfaces(hostIds, loaded, this.routes, titles)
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
        }
        result = this.current!
      }
    }
    if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
      verifyTerminalSurfaceIndexResult(
        result,
        this.projectedWorkspaces,
        hostIds,
        loaded,
        (key) => this.homeOf(key),
        (hosts, parts, routes) => projectTerminalSurfaces(hosts, parts, routes, titles)
      )
    }
    return result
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
    return this.current?.worktreeIds.has(worktreeId)
      ? this.projectedWorkspaces.get(worktreeId)
      : undefined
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

function projectTerminalSurfaces(
  hostIds: readonly ExecutionHostId[],
  loaded: readonly (LoadedWorkspaceLayoutRead | null)[],
  routes: ReadonlyMap<string, ExecutionHostId | null>,
  generatedTitlesEnabled: boolean
): MainTerminalSurfaces {
  const partitions: LoadedPartition[] = []
  const worktreeIds = new Set<string>()
  const paneFacts = new Map<string, MainPaneFacts>()
  const held = { tabIds: new Set<string>(), ptyIds: new Set<string>() }
  const index = (partition: LoadedPartition, workspaces: Record<string, WorkspaceLayout>) => {
    for (const workspace of Object.values(workspaces)) {
      worktreeIds.add(workspace.worktreeId)
      for (const [paneKey, facts] of collectWorkspacePaneFacts(workspace, held)) {
        paneFacts.set(paneKey, facts)
      }
    }
    partitions.push({ ...partition, layout: { ...partition.layout, workspaces } })
  }
  const spills: [LoadedPartition, WorkspaceLayout][] = []
  hostIds.forEach((hostId, at) => {
    const partition = loaded[at]
    if (!partition) {
      return
    }
    if (parseExecutionHostId(hostId)?.kind === 'runtime') {
      // A paired server's own workspaces stay the window's; only a local one's spilled rows count.
      for (const [key, workspace] of Object.entries(partition.layout.workspaces)) {
        if (routes.get(key) === LOCAL_EXECUTION_HOST_ID) {
          spills.push([partition, workspace])
        }
      }
      return
    }
    // Only the owning partition's copy counts; a stray copy elsewhere is not a second pane.
    index(
      partition,
      Object.fromEntries(
        Object.entries(partition.layout.workspaces).filter(([key]) => routes.get(key) === hostId)
      )
    )
  })
  // After every owner: a tab or terminal the local partition also holds is indexed once, there.
  for (const [partition, workspace] of spills) {
    const tabs = workspace.tabs.filter((tab) =>
      spilledTerminalTab(
        workspace,
        tab,
        held,
        (ptyId) => pairedRuntimeHostOfBinding(ptyId) !== null
      )
    )
    if (tabs.length > 0) {
      index(partition, { [workspace.worktreeId]: { ...workspace, tabs } })
    }
  }
  const projected = projectRuntimeSurfaces(partitions, generatedTitlesEnabled)
  return {
    tabs: [...projected.tabs.values()],
    leaves: toRuntimeSyncedLeaves(projected),
    worktreeIds,
    paneFacts
  }
}
