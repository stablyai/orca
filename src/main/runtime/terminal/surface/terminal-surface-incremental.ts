// Incremental updates for TerminalSurfaceIndex when partitions come from partial reloads.

import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type {
  RuntimeSyncedLeaf,
  RuntimeSyncedTab
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { LoadedWorkspaceLayoutRead } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import type { WorkspaceLayout } from '../../../../shared/workspace-layout/workspace-layout-model'
import type { ProjectedWorkspace } from './projected-workspaces-by-worktree'
import {
  assembleWorkspaceSurfaces,
  type MainPaneFacts,
  type WorkspaceSurfaceCache,
  type WorkspaceSurfaces
} from './terminal-surface-workspaces'
import { partialReloadKeysBetween } from './workspace-layout-partition-merge'

type AssembledSurfaces = {
  tabs: RuntimeSyncedTab[]
  leaves: RuntimeSyncedLeaf[]
  worktreeIds: ReadonlySet<string>
  paneFacts: ReadonlyMap<string, MainPaneFacts>
}

export type MainSurfacesDelta = {
  from: AssembledSurfaces
  removedTabs: readonly RuntimeSyncedTab[]
  addedTabs: readonly RuntimeSyncedTab[]
  removedLeaves: readonly RuntimeSyncedLeaf[]
  addedLeaves: readonly RuntimeSyncedLeaf[]
}

const surfaceDeltas = new WeakMap<AssembledSurfaces, MainSurfacesDelta>()

/** Exact tab/leaf diff between two consecutive incrementally spliced MainTerminalSurfaces snapshots. */
export function surfaceDeltaBetween(
  previous: AssembledSurfaces,
  next: AssembledSurfaces
): MainSurfacesDelta | null {
  const delta = surfaceDeltas.get(next)
  return delta && delta.from === previous ? delta : null
}

/** Splice one replaced workspace's share into the assembled surfaces without flattening untouched workspaces. */
function replaceWorkspaceSurfaces(
  previous: AssembledSurfaces,
  previousShares: readonly WorkspaceSurfaces[],
  nextShares: readonly WorkspaceSurfaces[],
  slot: number,
  oldShare: WorkspaceSurfaces,
  newShare: WorkspaceSurfaces
): AssembledSurfaces {
  let tabOffset = 0
  let leafOffset = 0
  for (let i = 0; i < slot; i++) {
    tabOffset += previousShares[i]!.tabs.length
    leafOffset += previousShares[i]!.leaves.length
  }
  const tabs = [
    ...previous.tabs.slice(0, tabOffset),
    ...newShare.tabs,
    ...previous.tabs.slice(tabOffset + oldShare.tabs.length)
  ]
  const leaves = [
    ...previous.leaves.slice(0, leafOffset),
    ...newShare.leaves,
    ...previous.leaves.slice(leafOffset + oldShare.leaves.length)
  ]
  const samePaneKeys =
    oldShare.paneFacts.length === newShare.paneFacts.length &&
    oldShare.paneFacts.every(([key], index) => newShare.paneFacts[index]![0] === key)
  let paneFacts: Map<string, MainPaneFacts>
  if (samePaneKeys) {
    paneFacts = new Map(previous.paneFacts)
    for (const [paneKey, facts] of newShare.paneFacts) {
      paneFacts.set(paneKey, facts)
    }
  } else {
    paneFacts = new Map()
    for (const share of nextShares) {
      for (const [paneKey, facts] of share.paneFacts) {
        paneFacts.set(paneKey, facts)
      }
    }
  }
  const worktreeIds =
    oldShare.worktreeId === newShare.worktreeId
      ? previous.worktreeIds
      : new Set(nextShares.map((share) => share.worktreeId))
  const next: AssembledSurfaces = { tabs, leaves, worktreeIds, paneFacts }
  surfaceDeltas.set(next, {
    from: previous,
    removedTabs: oldShare.tabs,
    addedTabs: newShare.tabs,
    removedLeaves: oldShare.leaves,
    addedLeaves: newShare.leaves
  })
  return next
}

export type IncrementalSurfaceState = {
  assembledFrom: readonly WorkspaceSurfaces[]
  shareIndexByKey: ReadonlyMap<string, number>
  tabOwnerByTabId: Map<string, string>
  hasRuntimeSpillCandidates: boolean
}

function removedHeldTabOrPty(oldShare: WorkspaceSurfaces, newShare: WorkspaceSurfaces): boolean {
  const nextTabIds = new Set(newShare.tabs.map((tab) => tab.tabId))
  if (oldShare.tabs.some((tab) => !nextTabIds.has(tab.tabId))) {
    return true
  }
  const nextPtyIds = new Set<string>()
  for (const leaf of newShare.leaves) {
    if (leaf.ptyId !== null) {
      nextPtyIds.add(leaf.ptyId)
    }
  }
  return oldShare.leaves.some((leaf) => leaf.ptyId !== null && !nextPtyIds.has(leaf.ptyId))
}

export type IncrementalSurfaceUpdateArgs = {
  hostIds: readonly WorkspaceSessionPartitionId[]
  loaded: readonly (LoadedWorkspaceLayoutRead | null)[]
  titles: boolean
  projectedFrom: readonly (LoadedWorkspaceLayoutRead | null)[]
  projectedHostIds: readonly WorkspaceSessionPartitionId[]
  routes: ReadonlyMap<string, WorkspaceSessionPartitionId | null>
  projectedWorkspaces: Map<string, ProjectedWorkspace>
  projectedPartitionByWorktree: Map<string, number>
  workspaceSurfaces: WorkspaceSurfaceCache
  state: IncrementalSurfaceState
  current: AssembledSurfaces
  homeOf: (key: string) => WorkspaceSessionPartitionId | null
}

/** Update only partially reloaded workspaces; null when any workspace moved, re-routed, or collided on a tab id. */
export function applyIncrementalSurfaceUpdate(args: IncrementalSurfaceUpdateArgs): {
  current: AssembledSurfaces
  assembledFrom: readonly WorkspaceSurfaces[]
  changedWorktreeIds: string[]
} | null {
  const {
    hostIds,
    loaded,
    titles,
    projectedFrom,
    projectedHostIds,
    routes,
    projectedWorkspaces,
    projectedPartitionByWorktree,
    workspaceSurfaces,
    state: { assembledFrom, shareIndexByKey, tabOwnerByTabId, hasRuntimeSpillCandidates },
    current,
    homeOf
  } = args
  if (
    hostIds.length !== projectedHostIds.length ||
    !hostIds.every((id, i) => id === projectedHostIds[i])
  ) {
    return null
  }
  const touched: {
    partitionIndex: number
    hostId: WorkspaceSessionPartitionId
    partition: LoadedWorkspaceLayoutRead
    keys: Set<string>
  }[] = []
  for (let i = 0; i < hostIds.length; i++) {
    const next = loaded[i]
    const prev = projectedFrom[i]
    if (next === prev) {
      continue
    }
    const hostId = hostIds[i]!
    // Any runtime partition change may add/remove spilled local tabs; recompute whole.
    if (!prev || !next || parseExecutionHostId(hostId)?.kind === 'runtime') {
      return null
    }
    const keys = partialReloadKeysBetween(prev, next)
    if (!keys) {
      return null
    }
    touched.push({ partitionIndex: i, hostId, partition: next, keys })
  }
  if (touched.length === 0) {
    return { current, assembledFrom, changedWorktreeIds: [] }
  }
  const ownedChanges: {
    partitionIndex: number
    hostId: WorkspaceSessionPartitionId
    partition: LoadedWorkspaceLayoutRead
    key: string
    workspace: WorkspaceLayout
    slot: number
    oldShare: WorkspaceSurfaces
  }[] = []
  for (const { partitionIndex, hostId, partition, keys } of touched) {
    for (const key of keys) {
      const home = homeOf(key)
      if (home !== routes.get(key)) {
        return null
      }
      if (home !== hostId) {
        continue
      }
      const workspace = partition.layout.workspaces[key]
      const slot = shareIndexByKey.get(key)
      if (!workspace || slot === undefined) {
        return null
      }
      const oldShare = assembledFrom[slot]!
      if (workspace.worktreeId !== oldShare.worktreeId) {
        return null
      }
      ownedChanges.push({ partitionIndex, hostId, partition, key, workspace, slot, oldShare })
    }
  }
  const replaced: {
    key: string
    slot: number
    oldShare: WorkspaceSurfaces
    newShare: WorkspaceSurfaces
  }[] = []
  const newTabOwners = new Map<string, string>()
  for (const change of ownedChanges) {
    const newShare = workspaceSurfaces.updateOne(
      change.hostId,
      change.partition,
      change.key,
      change.workspace,
      titles
    )
    if (newShare !== change.oldShare) {
      if (hasRuntimeSpillCandidates && removedHeldTabOrPty(change.oldShare, newShare)) {
        // Dropping a local tab or pty can unmask a previously shadowed spilled copy in a runtime partition.
        return null
      }
      for (const tab of newShare.tabs) {
        const existingOwner = tabOwnerByTabId.get(tab.tabId)
        if (
          newTabOwners.has(tab.tabId) ||
          (existingOwner !== undefined && existingOwner !== change.key)
        ) {
          workspaceSurfaces.clear()
          return null
        }
        newTabOwners.set(tab.tabId, change.key)
      }
      replaced.push({
        key: change.key,
        slot: change.slot,
        oldShare: change.oldShare,
        newShare
      })
    }
  }
  const changedWorktreeIds: string[] = []
  for (const { partitionIndex, partition, key, workspace } of ownedChanges) {
    changedWorktreeIds.push(workspace.worktreeId)
    const existing = projectedWorkspaces.get(workspace.worktreeId)
    if (existing?.key === key) {
      projectedWorkspaces.set(workspace.worktreeId, {
        key,
        workspace,
        desktopView: partition.desktopView,
        facts: partition.facts
      })
      projectedPartitionByWorktree.set(workspace.worktreeId, partitionIndex)
    }
  }
  if (replaced.length === 0) {
    return { current, assembledFrom, changedWorktreeIds }
  }
  const nextShares = [...assembledFrom]
  for (const { key, slot, oldShare, newShare } of replaced) {
    for (const tab of oldShare.tabs) {
      if (tabOwnerByTabId.get(tab.tabId) === key) {
        tabOwnerByTabId.delete(tab.tabId)
      }
    }
    for (const tab of newShare.tabs) {
      tabOwnerByTabId.set(tab.tabId, key)
    }
    nextShares[slot] = newShare
  }
  const nextCurrent =
    replaced.length === 1
      ? replaceWorkspaceSurfaces(
          current,
          assembledFrom,
          nextShares,
          replaced[0]!.slot,
          replaced[0]!.oldShare,
          replaced[0]!.newShare
        )
      : assembleWorkspaceSurfaces(nextShares)
  return { current: nextCurrent, assembledFrom: nextShares, changedWorktreeIds }
}
