// Main's terminal surfaces one workspace at a time, kept while the records they come from are the same objects, so a
// layout write re-projects only the workspaces it replaced (a partition reload keeps untouched workspaces' objects).

import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { markImmutableSyncedTab } from '../identity/synced-tab-equality'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { worktreeIdsEqual } from '../../../../shared/worktree/id'
import type {
  RuntimeSyncedLeaf,
  RuntimeSyncedTab
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { LoadedWorkspaceLayoutRead } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import { collectLayoutLeafIdsInOrder } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { WorkspaceLayout } from '../../../../shared/workspace-layout/workspace-layout-model'
import { projectRuntimeSurfaces } from '../records/runtime-leaf-record-projection'
import { bindingOf } from './pane-live-facts'
import type { ProjectedWorkspace } from './projected-workspaces-by-worktree'
import { collectRuntimeSpillCandidates } from './terminal-surface-routing'
import { appendSpilledRuntimeShares, type CachedSurfaceEntry } from './terminal-surface-spill'

export type MainPaneFacts = { binding: string; sleeping: boolean; incarnationId?: string }

/** One workspace's share of main's surfaces, in the order the whole projection lists them. */
export type WorkspaceSurfaces = {
  worktreeId: string
  tabs: readonly RuntimeSyncedTab[]
  leaves: readonly RuntimeSyncedLeaf[]
  paneFacts: readonly (readonly [string, MainPaneFacts])[]
}

export function collectWorkspacePaneFacts(
  workspace: WorkspaceLayout,
  held?: { tabIds: Set<string>; ptyIds: Set<string> }
): (readonly [string, MainPaneFacts])[] {
  const paneFacts: (readonly [string, MainPaneFacts])[] = []
  for (const tab of workspace.tabs) {
    if (tab.kind !== 'terminal') {
      continue
    }
    held?.tabIds.add(tab.entityId)
    for (const leafId of collectLayoutLeafIdsInOrder(tab.panes.root)) {
      const leaf = workspace.leaves?.[leafId] ?? {}
      if (leaf.ptyId) {
        held?.ptyIds.add(leaf.ptyId)
      }
      paneFacts.push([
        `${tab.entityId}::${leafId}`,
        {
          binding: bindingOf(leaf),
          sleeping: leaf.sleeping !== undefined,
          ...(leaf.incarnationId ? { incarnationId: leaf.incarnationId } : {})
        }
      ])
    }
  }
  return paneFacts
}

export function toRuntimeSyncedLeaves(
  projected: ReturnType<typeof projectRuntimeSurfaces>
): RuntimeSyncedLeaf[] {
  return projected.panes.map(({ tab, worktreeId, leafId, ptyId, liveTitle }) => ({
    tabId: tab.entityId,
    worktreeId,
    leafId,
    paneRuntimeId: -1,
    ptyId,
    paneTitle: null,
    title: projected.tabs.get(tab.entityId)?.title ?? liveTitle
  }))
}

/** The workspace's surfaces, projected as the whole-partition projection does them. */
export function projectWorkspaceSurfaces(
  partition: LoadedWorkspaceLayoutRead,
  key: string,
  workspace: WorkspaceLayout,
  generatedTitlesEnabled: boolean
): WorkspaceSurfaces {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return { worktreeId: workspace.worktreeId, tabs: [], leaves: [], paneFacts: [] }
  }
  const paneFacts = collectWorkspacePaneFacts(workspace)
  const projected = projectRuntimeSurfaces(
    [{ ...partition, layout: { ...partition.layout, workspaces: { [key]: workspace } } }],
    generatedTitlesEnabled
  )
  return {
    worktreeId: workspace.worktreeId,
    tabs: [...projected.tabs.values()].map(markImmutableSyncedTab),
    leaves: toRuntimeSyncedLeaves(projected),
    paneFacts
  }
}

/** What a workspace's surfaces read, as identities: the workspace and its terminal tabs' pane views and row facts. */
function inputsOf(
  partition: LoadedWorkspaceLayoutRead,
  hostId: WorkspaceSessionPartitionId,
  workspace: WorkspaceLayout,
  generatedTitlesEnabled: boolean
): unknown[] {
  const inputs: unknown[] = [hostId, workspace, generatedTitlesEnabled]
  for (const tab of workspace.tabs) {
    if (tab.kind === 'terminal') {
      inputs.push(
        partition.desktopView.panes[tab.entityId],
        partition.facts.terminalRows[tab.entityId]
      )
    }
  }
  return inputs
}

export class WorkspaceSurfaceCache {
  private readonly byKey = new Map<string, CachedSurfaceEntry>()
  private readonly spillByKey = new Map<string, CachedSurfaceEntry>()

  /** The workspace's surfaces: the cached object while its inputs are the same, or its projection is unchanged. */
  private surfacesOf(
    hostId: WorkspaceSessionPartitionId,
    partition: LoadedWorkspaceLayoutRead,
    key: string,
    workspace: WorkspaceLayout,
    generatedTitlesEnabled: boolean
  ): WorkspaceSurfaces {
    const inputs = inputsOf(partition, hostId, workspace, generatedTitlesEnabled)
    const cached = this.byKey.get(key)
    if (cached && sameItems(cached.inputs, inputs)) {
      return cached.surfaces
    }
    const projected = projectWorkspaceSurfaces(partition, key, workspace, generatedTitlesEnabled)
    const json = JSON.stringify(projected)
    const surfaces = cached?.json === json ? cached.surfaces : projected
    this.byKey.set(key, { inputs, json, surfaces })
    return surfaces
  }

  /** Recompute one workspace's share from the cache without scanning the partition. */
  updateOne(
    hostId: WorkspaceSessionPartitionId,
    partition: LoadedWorkspaceLayoutRead,
    key: string,
    workspace: WorkspaceLayout,
    generatedTitlesEnabled: boolean
  ): WorkspaceSurfaces {
    return this.surfacesOf(hostId, partition, key, workspace, generatedTitlesEnabled)
  }

  /** Drop one workspace's cached share after incremental removal. */
  delete(key: string): void {
    this.byKey.delete(key)
  }

  /** Clear cached shares when falling back to a whole projection. */
  clear(): void {
    this.byKey.clear()
    this.spillByKey.clear()
  }

  /** Each owned workspace's share in partition order, followed by any spilled runtime tabs;
   *  null only when a tab id is held by two owned workspaces and only the whole projection is exact. */
  shares(
    hostIds: readonly WorkspaceSessionPartitionId[],
    loaded: readonly (LoadedWorkspaceLayoutRead | null)[],
    routes: ReadonlyMap<string, WorkspaceSessionPartitionId | null>,
    generatedTitlesEnabled: boolean
  ): WorkspaceSurfaces[] | null {
    return (
      this.sharesWithIndex(hostIds, loaded, routes, generatedTitlesEnabled)?.assembledFrom ?? null
    )
  }

  /** Same as `shares`, plus workspace-key slot, tab-id ownership, and spill-candidate indexes for incremental updates. */
  sharesWithIndex(
    hostIds: readonly WorkspaceSessionPartitionId[],
    loaded: readonly (LoadedWorkspaceLayoutRead | null)[],
    routes: ReadonlyMap<string, WorkspaceSessionPartitionId | null>,
    generatedTitlesEnabled: boolean
  ): {
    assembledFrom: WorkspaceSurfaces[]
    shareIndexByKey: Map<string, number>
    tabOwnerByTabId: Map<string, string>
    worktreeKeyCount: Map<string, number>
    spillCandidateTabIds: Set<string>
    spillCandidatePtyIds: Set<string>
    spillHeldPtyIds: Set<string>
  } | null {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return null
    }
    const candidateSpills = collectRuntimeSpillCandidates(hostIds, loaded, routes)
    const shares: WorkspaceSurfaces[] = []
    const shareIndexByKey = new Map<string, number>()
    const tabOwnerByTabId = new Map<string, string>()
    const worktreeKeyCount = new Map<string, number>()
    const heldTabIds = candidateSpills.length > 0 ? new Set<string>() : null
    const heldPtyIds = candidateSpills.length > 0 ? new Set<string>() : null
    for (const [at, hostId] of hostIds.entries()) {
      const partition = loaded[at]
      if (parseExecutionHostId(hostId)?.kind === 'runtime') {
        continue
      }
      for (const [key, workspace] of Object.entries(partition?.layout.workspaces ?? {})) {
        if (routes.get(key) !== hostId) {
          continue
        }
        const share = this.surfacesOf(hostId, partition!, key, workspace, generatedTitlesEnabled)
        for (const tab of share.tabs) {
          if (tabOwnerByTabId.has(tab.tabId)) {
            // The whole projection answers until the duplicate goes; cached shares would only leak.
            this.clear()
            return null
          }
          tabOwnerByTabId.set(tab.tabId, key)
          heldTabIds?.add(tab.tabId)
        }
        if (heldPtyIds) {
          for (const leaf of share.leaves) {
            if (leaf.ptyId) {
              heldPtyIds.add(leaf.ptyId)
            }
          }
        }
        worktreeKeyCount.set(share.worktreeId, (worktreeKeyCount.get(share.worktreeId) ?? 0) + 1)
        shareIndexByKey.set(key, shares.length)
        shares.push(share)
      }
    }
    const { spillCandidateTabIds, spillCandidatePtyIds, spillHeldPtyIds } =
      appendSpilledRuntimeShares({
        candidateSpills,
        heldTabIds,
        heldPtyIds,
        shares,
        tabOwnerByTabId,
        worktreeKeyCount,
        spillByKey: this.spillByKey,
        generatedTitlesEnabled,
        sameInputs: sameItems,
        projectShare: projectWorkspaceSurfaces
      })
    for (const key of this.byKey.keys()) {
      if (!shareIndexByKey.has(key)) {
        this.byKey.delete(key)
      }
    }
    return {
      assembledFrom: shares,
      shareIndexByKey,
      tabOwnerByTabId,
      worktreeKeyCount,
      spillCandidateTabIds,
      spillCandidatePtyIds,
      spillHeldPtyIds
    }
  }
}

export function assembleWorkspaceSurfaces(shares: readonly WorkspaceSurfaces[]): {
  tabs: RuntimeSyncedTab[]
  leaves: RuntimeSyncedLeaf[]
  worktreeIds: ReadonlySet<string>
  paneFacts: ReadonlyMap<string, MainPaneFacts>
} {
  return {
    tabs: shares.flatMap((share) => share.tabs),
    leaves: shares.flatMap((share) => share.leaves),
    worktreeIds: new Set(shares.map((share) => share.worktreeId)),
    paneFacts: new Map(shares.flatMap((share) => share.paneFacts))
  }
}

export function sameRoutes(
  left: ReadonlyMap<string, WorkspaceSessionPartitionId | null>,
  right: ReadonlyMap<string, WorkspaceSessionPartitionId | null>
): boolean {
  if (left.size !== right.size) {
    return false
  }
  for (const [key, hostId] of left) {
    if (!right.has(key) || right.get(key) !== hostId) {
      return false
    }
  }
  return true
}

/** What a workspace's session.tabs rows are projected from (projectSessionTabs), as identities. */
export function sessionRowInputs(
  { key, workspace, desktopView: view, facts }: ProjectedWorkspace,
  generatedTitlesEnabled: boolean
): unknown[] {
  const inputs: unknown[] = [
    key,
    workspace,
    view.activeGroupIdByWorktree?.[key],
    view.groups[key],
    view.editorDrafts[key],
    facts.tabLabels[key],
    facts.browserTabs[key],
    generatedTitlesEnabled
  ]
  for (const tab of workspace.tabs) {
    if (tab.kind === 'terminal') {
      inputs.push(view.panes[tab.entityId], facts.terminalRows[tab.entityId])
    }
  }
  return inputs
}

export function sameItems(left: readonly unknown[] | null, right: readonly unknown[]): boolean {
  return left?.length === right.length && left.every((item, index) => item === right[index])
}

/** The terminal a pane's binding names: same workspace, and the stamped incarnation if any. */
export type BoundTerminal = { worktreeId: string; incarnationId: string | null }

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
