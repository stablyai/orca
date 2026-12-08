// Cached projection of legacy spilled local terminal tabs inside runtime:* partitions.

import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { LoadedWorkspaceLayoutRead } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import { collectLayoutLeafIdsInOrder } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { WorkspaceLayout } from '../../../../shared/workspace-layout/workspace-layout-model'
import {
  pairedRuntimeHostOfBinding,
  spilledTerminalTab,
  type RuntimeSpillCandidate
} from './terminal-surface-routing'
import type { WorkspaceSurfaces } from './terminal-surface-workspaces'

export type CachedSurfaceEntry = {
  inputs: unknown[]
  json: string
  surfaces: WorkspaceSurfaces
}

/** Project and append spilled runtime shares after owned shares, tracking candidate/held sets for incremental updates. */
export function appendSpilledRuntimeShares(args: {
  candidateSpills: readonly RuntimeSpillCandidate[]
  heldTabIds: Set<string> | null
  heldPtyIds: Set<string> | null
  shares: WorkspaceSurfaces[]
  tabOwnerByTabId: Map<string, string>
  worktreeKeyCount: Map<string, number>
  spillByKey: Map<string, CachedSurfaceEntry>
  generatedTitlesEnabled: boolean
  sameInputs: (left: readonly unknown[] | null, right: readonly unknown[]) => boolean
  projectShare: (
    partition: LoadedWorkspaceLayoutRead,
    key: string,
    workspace: WorkspaceLayout,
    generatedTitlesEnabled: boolean
  ) => WorkspaceSurfaces
}): {
  spillCandidateTabIds: Set<string>
  spillCandidatePtyIds: Set<string>
  spillHeldPtyIds: Set<string>
} {
  const {
    candidateSpills,
    heldTabIds,
    heldPtyIds,
    shares,
    tabOwnerByTabId,
    worktreeKeyCount,
    spillByKey,
    generatedTitlesEnabled,
    sameInputs,
    projectShare
  } = args
  const spillCandidateTabIds = new Set<string>()
  const spillCandidatePtyIds = new Set<string>()
  const spillHeldPtyIds = new Set<string>()
  const activeSpillKeys = new Set<string>()

  if (candidateSpills.length > 0) {
    const held = { tabIds: heldTabIds!, ptyIds: heldPtyIds! }
    const isForeign = (ptyId: string): boolean => pairedRuntimeHostOfBinding(ptyId) !== null
    for (const { hostId, partition, key, workspace } of candidateSpills) {
      for (const tab of workspace.tabs) {
        if (tab.kind !== 'terminal') {
          continue
        }
        spillCandidateTabIds.add(tab.entityId)
        for (const leafId of collectLayoutLeafIdsInOrder(tab.panes.root)) {
          const ptyId = workspace.leaves?.[leafId]?.ptyId
          if (ptyId) {
            spillCandidatePtyIds.add(ptyId)
          }
        }
      }
      const spilledTabs = workspace.tabs.filter((tab) =>
        spilledTerminalTab(workspace, tab, held, isForeign)
      )
      if (spilledTabs.length === 0) {
        continue
      }
      const spillKey = `spill\0${hostId}\0${key}`
      const share = cachedSpillShare({
        spillByKey,
        spillKey,
        hostId,
        partition,
        sourceWorkspace: workspace,
        spilledTabs,
        generatedTitlesEnabled,
        sameInputs,
        projectShare
      })
      for (const tab of share.tabs) {
        held.tabIds.add(tab.tabId)
        tabOwnerByTabId.set(tab.tabId, spillKey)
      }
      for (const leaf of share.leaves) {
        if (leaf.ptyId) {
          held.ptyIds.add(leaf.ptyId)
          spillHeldPtyIds.add(leaf.ptyId)
        }
      }
      worktreeKeyCount.set(share.worktreeId, (worktreeKeyCount.get(share.worktreeId) ?? 0) + 1)
      activeSpillKeys.add(spillKey)
      shares.push(share)
    }
  }

  for (const spillKey of spillByKey.keys()) {
    if (!activeSpillKeys.has(spillKey)) {
      spillByKey.delete(spillKey)
    }
  }
  return { spillCandidateTabIds, spillCandidatePtyIds, spillHeldPtyIds }
}

function cachedSpillShare(args: {
  spillByKey: Map<string, CachedSurfaceEntry>
  spillKey: string
  hostId: WorkspaceSessionPartitionId
  partition: LoadedWorkspaceLayoutRead
  sourceWorkspace: WorkspaceLayout
  spilledTabs: WorkspaceLayout['tabs']
  generatedTitlesEnabled: boolean
  sameInputs: (left: readonly unknown[] | null, right: readonly unknown[]) => boolean
  projectShare: (
    partition: LoadedWorkspaceLayoutRead,
    key: string,
    workspace: WorkspaceLayout,
    generatedTitlesEnabled: boolean
  ) => WorkspaceSurfaces
}): WorkspaceSurfaces {
  const {
    spillByKey,
    spillKey,
    hostId,
    partition,
    sourceWorkspace,
    spilledTabs,
    generatedTitlesEnabled,
    sameInputs,
    projectShare
  } = args
  const inputs: unknown[] = [hostId, sourceWorkspace, generatedTitlesEnabled]
  for (const tab of spilledTabs) {
    inputs.push(
      tab.entityId,
      partition.desktopView.panes[tab.entityId],
      partition.facts.terminalRows[tab.entityId]
    )
  }
  const cached = spillByKey.get(spillKey)
  if (cached && sameInputs(cached.inputs, inputs)) {
    return cached.surfaces
  }
  const spilledWorkspace: WorkspaceLayout = { ...sourceWorkspace, tabs: spilledTabs }
  const projected = projectShare(
    partition,
    spilledWorkspace.worktreeId,
    spilledWorkspace,
    generatedTitlesEnabled
  )
  const json = JSON.stringify(projected)
  const surfaces = cached?.json === json ? cached.surfaces : projected
  spillByKey.set(spillKey, { inputs, json, surfaces })
  return surfaces
}
