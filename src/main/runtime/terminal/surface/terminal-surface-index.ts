// Project main-owned panes from layout, including older builds' spilled local tabs; paired-server workspaces remain window-mirrored (#18202).

import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type {
  RuntimeSyncedLeaf,
  RuntimeSyncedTab,
  RuntimeSyncWindowGraph
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { LoadedWorkspaceLayoutRead } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import type {
  LayoutTab,
  WorkspaceLayout
} from '../../../../shared/workspace-layout/workspace-layout-model'
import { collectLayoutLeafIdsInOrder } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { bindingOf } from './pane-live-facts'
import { worktreeIdsEqual } from '../../../../shared/worktree/id'
import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import { getPtyExecutionHost } from '../../../../shared/terminal/pty/lifecycle/terminal-execution-host'
import {
  projectSessionTabs,
  type ProjectedSessionTabs
} from '../../../../shared/workspace-layout/old-client/old-client-session-tabs-projection'
import { projectRuntimeSurfaces } from '../records/runtime-leaf-record-projection'
import type { WorkspaceLayoutReads } from './workspace-layout-stream'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { loadChatTabLayout } from '../../session-tabs/chat/agent-session-tab-layout'
import {
  projectedWorkspacesByWorktree,
  type ProjectedWorkspace
} from './projected-workspaces-by-worktree'

type LoadedPartition = LoadedWorkspaceLayoutRead

export type MainPaneFacts = { binding: string; sleeping: boolean; incarnationId?: string }

/** The terminal a pane's binding names: same workspace, and the stamped incarnation if any. */
export type BoundTerminal = { worktreeId: string; incarnationId: string | null }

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
  private leavesByPane = new Map<string, RuntimeSyncedLeaf>()
  private leavesByPty = new Map<string, RuntimeSyncedLeaf[]>()
  private leavesById = new Map<string, RuntimeSyncedLeaf[]>()
  private currentJson = ''
  /** The loaded partitions `current` was projected from: the projection's own cached objects. */
  private projectedFrom: (LoadedWorkspaceLayoutRead | null)[] = []
  private projectedHomes = ''
  private projectedTitles: boolean | null = null
  /** Workspace key → its home partition, as of the last projection. */
  private routes = new Map<string, ExecutionHostId | null>()
  /** Worktree id → the first workspace its home partition holds for it in the last projection. */
  private projectedWorkspaces = new Map<string, ProjectedWorkspace>()
  private routesStale = true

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

  terminalLeaves(ptyId: string): readonly RuntimeSyncedLeaf[] {
    return this.leavesByPty.get(ptyId) ?? []
  }

  paneLeaves(tabId: string, leafId: string): readonly RuntimeSyncedLeaf[] {
    const leaf = this.leavesByPane.get(`${tabId}::${leafId}`)
    return leaf ? [leaf] : (this.leavesById.get(leafId) ?? [])
  }

  /** Main's surfaces now: re-projected only when a partition the projection holds was rewritten. */
  surfaces(): MainTerminalSurfaces {
    const reads = this.deps.reads()
    const hostIds = this.deps.hostIds()
    const loaded = hostIds.map((hostId) => reads?.readPartition(hostId) ?? null)
    const samePartitions =
      loaded.length === this.projectedFrom.length &&
      loaded.every((partition, index) => partition === this.projectedFrom[index])
    // The titles setting changes tab titles with no write, so it keys the cache too.
    const titles = this.deps.generatedTitlesEnabled()
    if (this.current && samePartitions && !this.routesStale && titles === this.projectedTitles) {
      return this.current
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
    const homes = JSON.stringify([...this.routes])
    if (
      this.current &&
      samePartitions &&
      homes === this.projectedHomes &&
      titles === this.projectedTitles
    ) {
      return this.current
    }
    this.projectedTitles = titles
    this.projectedFrom = loaded
    this.projectedHomes = homes
    this.projectedWorkspaces = projectedWorkspacesByWorktree(loaded, hostIds, this.routes)
    const next = this.project(hostIds, loaded)
    const json = JSON.stringify({
      tabs: next.tabs,
      leaves: next.leaves,
      paneFacts: [...next.paneFacts]
    })
    // The same object when nothing changed, so a write that moves no pane installs nothing.
    if (!this.current || json !== this.currentJson) {
      this.current = next
      this.currentJson = json
      this.leavesByPane.clear()
      this.leavesByPty.clear()
      this.leavesById.clear()
      for (const leaf of next.leaves) {
        this.leavesByPane.set(`${leaf.tabId}::${leaf.leafId}`, leaf)
        const byId = this.leavesById.get(leaf.leafId) ?? []
        byId.push(leaf)
        this.leavesById.set(leaf.leafId, byId)
        if (leaf.ptyId) {
          const byPty = this.leavesByPty.get(leaf.ptyId) ?? []
          byPty.push(leaf)
          this.leavesByPty.set(leaf.ptyId, byPty)
        }
      }
    }
    return this.current
  }

  private project(
    hostIds: readonly ExecutionHostId[],
    loaded: readonly (LoadedWorkspaceLayoutRead | null)[]
  ): MainTerminalSurfaces {
    const partitions: LoadedPartition[] = []
    const worktreeIds = new Set<string>()
    const paneFacts = new Map<string, MainPaneFacts>()
    const held = { tabIds: new Set<string>(), ptyIds: new Set<string>() }
    const index = (partition: LoadedPartition, workspaces: Record<string, WorkspaceLayout>) => {
      for (const workspace of Object.values(workspaces)) {
        worktreeIds.add(workspace.worktreeId)
        for (const tab of workspace.tabs) {
          if (tab.kind !== 'terminal') {
            continue
          }
          held.tabIds.add(tab.entityId)
          for (const leafId of collectLayoutLeafIdsInOrder(tab.panes.root)) {
            const leaf = workspace.leaves?.[leafId] ?? {}
            if (leaf.ptyId) {
              held.ptyIds.add(leaf.ptyId)
            }
            paneFacts.set(`${tab.entityId}::${leafId}`, {
              binding: bindingOf(leaf),
              sleeping: leaf.sleeping !== undefined,
              ...(leaf.incarnationId ? { incarnationId: leaf.incarnationId } : {})
            })
          }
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
          if (this.routes.get(key) === LOCAL_EXECUTION_HOST_ID) {
            spills.push([partition, workspace])
          }
        }
        return
      }
      // Only the owning partition's copy counts; a stray copy elsewhere is not a second pane.
      index(
        partition,
        Object.fromEntries(
          Object.entries(partition.layout.workspaces).filter(
            ([key]) => this.routes.get(key) === hostId
          )
        )
      )
    })
    // After every owner: a tab or terminal the local partition also holds is indexed once, there.
    for (const [partition, workspace] of spills) {
      const tabs = workspace.tabs.filter((tab) => spilledTerminalTab(workspace, tab, held))
      if (tabs.length > 0) {
        index(partition, { [workspace.worktreeId]: { ...workspace, tabs } })
      }
    }
    const { tabs, panes } = projectRuntimeSurfaces(partitions, this.deps.generatedTitlesEnabled())
    return {
      tabs: [...tabs.values()],
      leaves: panes.map(({ tab, worktreeId, leafId, ptyId, liveTitle }) => ({
        tabId: tab.entityId,
        worktreeId,
        leafId,
        paneRuntimeId: -1,
        ptyId,
        paneTitle: null,
        title: tabs.get(tab.entityId)?.title ?? liveTitle
      })),
      worktreeIds,
      paneFacts
    }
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

  /** Main-owned rows from the partitions last projected: reads no session. */
  lastSessionTabsOf(worktreeId: string): ProjectedSessionTabs | null {
    const found = this.current?.worktreeIds.has(worktreeId)
      ? this.projectedWorkspaces.get(worktreeId)
      : undefined
    return found
      ? projectSessionTabs(
          found.key,
          found.workspace,
          found.desktopView,
          found.facts,
          this.deps.generatedTitlesEnabled()
        )
      : null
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

/** Replace window panes for main-owned workspaces; reuse mounted renderer ids/titles, park others, and expose bound terminals only after registration. */
export function composeMainTerminalSurfaces(
  graph: RuntimeSyncWindowGraph,
  main: MainTerminalSurfaces,
  /** The registered terminal of that id: a saved binding alone is not a live one. */
  registered: (ptyId: string) => BoundTerminal | null
): RuntimeSyncWindowGraph {
  const mounted = new Map(
    (graph.mountedLeaves ?? []).map((leaf) => [`${leaf.tabId}::${leaf.leafId}`, leaf])
  )
  const notMain = (surface: { worktreeId: string }): boolean =>
    !main.worktreeIds.has(surface.worktreeId)
  return {
    ...graph,
    tabs: [...graph.tabs.filter(notMain), ...main.tabs],
    leaves: [
      ...graph.leaves.filter(notMain),
      ...main.leaves.map((bound) => {
        const holds =
          bound.ptyId !== null &&
          (pairedRuntimeHostOfBinding(bound.ptyId) !== null ||
            terminalHoldsPane(
              registered(bound.ptyId),
              bound,
              main.paneFacts.get(`${bound.tabId}::${bound.leafId}`)
            ))
        const leaf = bound.ptyId && !holds ? { ...bound, ptyId: null } : bound
        const shown = mounted.get(`${leaf.tabId}::${leaf.leafId}`)
        if (!shown) {
          return { ...leaf, parked: true }
        }
        return {
          ...leaf,
          paneRuntimeId: shown.paneRuntimeId,
          paneTitle: shown.paneTitle ?? null,
          paneTitleAuthoritativeRevision: shown.paneTitleAuthoritativeRevision,
          ...(shown.parked ? { parked: true } : {})
        }
      })
    ]
  }
}

/** A local workspace's terminal tab left in a server's partition that no owner partition holds. */
function spilledTerminalTab(
  workspace: WorkspaceLayout,
  tab: LayoutTab,
  held: { tabIds: ReadonlySet<string>; ptyIds: ReadonlySet<string> }
): boolean {
  return (
    tab.kind === 'terminal' &&
    !held.tabIds.has(tab.entityId) &&
    !collectLayoutLeafIdsInOrder(tab.panes.root).some((leafId) => {
      const ptyId = workspace.leaves?.[leafId]?.ptyId
      // A terminal a paired server runs is that server's, not a local tab an older build spilled.
      return (
        ptyId !== undefined &&
        (held.ptyIds.has(ptyId) || pairedRuntimeHostOfBinding(ptyId) !== null)
      )
    })
  )
}

/** Paired-runtime ids name a foreign host whose terminals never register here; their saved binding stands without a local record. */
export function pairedRuntimeHostOfBinding(ptyId: string): ExecutionHostId | 'foreign' | null {
  return isRemoteRuntimePtyId(ptyId) ? getPtyExecutionHost(ptyId) : null
}

/** Bindings require matching workspace and stamped incarnation; PTY ids alone can collide across restart or adoption. */
export function terminalHoldsPane(
  terminal: BoundTerminal | null,
  pane: { worktreeId: string },
  facts: Pick<MainPaneFacts, 'incarnationId'> | undefined
): boolean {
  return (
    terminal !== null &&
    worktreeIdsEqual(terminal.worktreeId, pane.worktreeId) &&
    (facts?.incarnationId === undefined || terminal.incarnationId === facts.incarnationId)
  )
}
