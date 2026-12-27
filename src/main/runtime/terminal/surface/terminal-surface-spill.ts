// Cached projection of legacy spilled local terminal tabs inside runtime:* partitions.

import { structuralValuesEqualIgnoringUndefined } from '../../../../shared/collections/structural-value-equality'
import { markImmutableSyncedTab } from '../identity/synced-tab-equality'
import type { RuntimeSyncedLeaf } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { LoadedWorkspaceLayoutRead } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import { collectLayoutLeafIdsInOrder } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { WorkspaceLayout } from '../../../../shared/workspace-layout/workspace-layout-model'
import { projectRuntimeSurfaces } from '../records/runtime-leaf-record-projection'
import { bindingOf } from './pane-live-facts'
import {
  pairedRuntimeHostOfBinding,
  spilledTerminalTab,
  type RuntimeSpillCandidate
} from './terminal-surface-routing'
import type { MainPaneFacts, WorkspaceSurfaces } from './terminal-surface-workspaces'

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
    // Only a tab's sole pane inherits the tab name. Split panes keep independent titles.
    const manualTitle = tab.panes.root?.type === 'leaf' ? tab.customTitle?.trim() : undefined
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
          ...(manualTitle ? { manualTitle } : {}),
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

export type CachedSurfaceEntry = {
  inputs: unknown[]
  surfaces: WorkspaceSurfaces
}

export function spillKeyOf(hostId: WorkspaceSessionPartitionId, key: string): string {
  return `spill\0${hostId}\0${key}`
}

/** True when two versions of a local-routed runtime:* workspace have identical terminal tab/leaf/pty topology. */
export function sameSpillTerminalSignature(a: WorkspaceLayout, b: WorkspaceLayout): boolean {
  let ai = 0
  let bi = 0
  const aTabs = a.tabs
  const bTabs = b.tabs
  while (true) {
    while (ai < aTabs.length && aTabs[ai]!.kind !== 'terminal') {
      ai += 1
    }
    while (bi < bTabs.length && bTabs[bi]!.kind !== 'terminal') {
      bi += 1
    }
    const aTab = aTabs[ai]
    const bTab = bTabs[bi]
    if (!aTab && !bTab) {
      return true
    }
    if (!aTab || !bTab || aTab.kind !== 'terminal' || bTab.kind !== 'terminal') {
      return false
    }
    if (aTab.entityId !== bTab.entityId) {
      return false
    }
    const aLeaves = collectLayoutLeafIdsInOrder(aTab.panes.root)
    const bLeaves = collectLayoutLeafIdsInOrder(bTab.panes.root)
    if (aLeaves.length !== bLeaves.length) {
      return false
    }
    for (let i = 0; i < aLeaves.length; i++) {
      const leafId = aLeaves[i]!
      if (leafId !== bLeaves[i] || a.leaves?.[leafId]?.ptyId !== b.leaves?.[leafId]?.ptyId) {
        return false
      }
    }
    ai += 1
    bi += 1
  }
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
  spillIndexByKey: Map<string, number>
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
  const spillIndexByKey = new Map<string, number>()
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
      const spillKey = spillKeyOf(hostId, key)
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
      spillIndexByKey.set(spillKey, shares.length)
      shares.push(share)
    }
  }

  for (const spillKey of spillByKey.keys()) {
    if (!activeSpillKeys.has(spillKey)) {
      spillByKey.delete(spillKey)
    }
  }
  return { spillIndexByKey, spillCandidateTabIds, spillCandidatePtyIds, spillHeldPtyIds }
}

export function cachedSpillShare(args: {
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
  const surfaces =
    cached && structuralValuesEqualIgnoringUndefined(cached.surfaces, projected)
      ? cached.surfaces
      : projected
  spillByKey.set(spillKey, { inputs, surfaces })
  return surfaces
}
