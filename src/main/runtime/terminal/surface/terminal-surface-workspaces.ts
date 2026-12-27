// Main's terminal surfaces one workspace at a time, kept while the records they come from are the same objects, so a
// layout write re-projects only the workspaces it replaced (a partition reload keeps untouched workspaces' objects).

import { structuralValuesEqualIgnoringUndefined } from '../../../../shared/collections/structural-value-equality'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { worktreeIdsEqual } from '../../../../shared/worktree/id'
import type {
  RuntimeSyncedLeaf,
  RuntimeSyncedTab
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { LoadedWorkspaceLayoutRead } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import type { WorkspaceLayout } from '../../../../shared/workspace-layout/workspace-layout-model'
import type { ProjectedWorkspace } from './projected-workspaces-by-worktree'
import { collectRuntimeSpillCandidates } from './terminal-surface-routing'
import {
  appendSpilledRuntimeShares,
  cachedSpillShare,
  collectWorkspacePaneFacts,
  projectWorkspaceSurfaces,
  toRuntimeSyncedLeaves,
  type CachedSurfaceEntry
} from './terminal-surface-spill'
import { buildAssembledWorkspaceSurfaces } from './terminal-surface-assembled'

export { collectWorkspacePaneFacts, projectWorkspaceSurfaces, toRuntimeSyncedLeaves }

export type MainPaneFacts = {
  binding: string
  sleeping: boolean
  incarnationId?: string
  manualTitle?: string
}

/** One workspace's share of main's surfaces, in the order the whole projection lists them. */
export type WorkspaceSurfaces = {
  worktreeId: string
  tabs: readonly RuntimeSyncedTab[]
  leaves: readonly RuntimeSyncedLeaf[]
  paneFacts: readonly (readonly [string, MainPaneFacts])[]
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
    const surfaces =
      cached && structuralValuesEqualIgnoringUndefined(cached.surfaces, projected)
        ? cached.surfaces
        : projected
    this.byKey.set(key, { inputs, surfaces })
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

  /** Recompute one spilled runtime share in-place when its terminal tab/pty topology is unchanged. */
  updateSpillOne(
    hostId: WorkspaceSessionPartitionId,
    partition: LoadedWorkspaceLayoutRead,
    spillKey: string,
    sourceWorkspace: WorkspaceLayout,
    spilledTabs: WorkspaceLayout['tabs'],
    generatedTitlesEnabled: boolean
  ): WorkspaceSurfaces {
    return cachedSpillShare({
      spillByKey: this.spillByKey,
      spillKey,
      hostId,
      partition,
      sourceWorkspace,
      spilledTabs,
      generatedTitlesEnabled,
      sameInputs: sameItems,
      projectShare: projectWorkspaceSurfaces
    })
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
    spillIndexByKey: Map<string, number>
    tabOwnerByTabId: Map<string, string>
    worktreeKeyCount: Map<string, number>
    ownedCountByPartition: number[]
    spillCandidateTabIds: Set<string>
    spillCandidatePtyIds: Set<string>
    spillHeldPtyIds: Set<string>
  } | null {
    const candidateSpills = collectRuntimeSpillCandidates(hostIds, loaded, routes)
    const shares: WorkspaceSurfaces[] = []
    const shareIndexByKey = new Map<string, number>()
    const tabOwnerByTabId = new Map<string, string>()
    const worktreeKeyCount = new Map<string, number>()
    const ownedCountByPartition = hostIds.map(() => 0)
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
        ownedCountByPartition[at] = (ownedCountByPartition[at] ?? 0) + 1
        shareIndexByKey.set(key, shares.length)
        shares.push(share)
      }
    }
    const { spillIndexByKey, spillCandidateTabIds, spillCandidatePtyIds, spillHeldPtyIds } =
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
      spillIndexByKey,
      tabOwnerByTabId,
      worktreeKeyCount,
      ownedCountByPartition,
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
  return buildAssembledWorkspaceSurfaces(shares)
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
