// Incremental route & projected-workspace planning for runtime:* partition updates.

import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { LoadedWorkspaceLayoutRead } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import type { WorkspaceLayout } from '../../../../shared/workspace-layout/workspace-layout-model'
import type { ProjectedWorkspace } from './projected-workspaces-by-worktree'
import { sameSpillTerminalSignature, spillKeyOf } from './terminal-surface-spill'
export { applyRouteChanges } from './terminal-surface-routing'
import type { WorkspaceSurfaceCache, WorkspaceSurfaces } from './terminal-surface-workspaces'
import { partialReloadKeysBetween } from './workspace-layout-partition-merge'

export type TouchedPartition = {
  partitionIndex: number
  hostId: WorkspaceSessionPartitionId
  isRuntime: boolean
  prev: LoadedWorkspaceLayoutRead
  partition: LoadedWorkspaceLayoutRead
  keys: Set<string>
}

export function collectTouchedPartitions(
  hostIds: readonly WorkspaceSessionPartitionId[],
  projectedHostIds: readonly WorkspaceSessionPartitionId[],
  loaded: readonly (LoadedWorkspaceLayoutRead | null)[],
  projectedFrom: readonly (LoadedWorkspaceLayoutRead | null)[]
): TouchedPartition[] | null {
  if (
    hostIds.length !== projectedHostIds.length ||
    !hostIds.every((id, i) => id === projectedHostIds[i])
  ) {
    return null
  }
  const touched: TouchedPartition[] = []
  for (let i = 0; i < hostIds.length; i++) {
    const next = loaded[i]
    const prev = projectedFrom[i]
    if (next === prev) {
      continue
    }
    const hostId = hostIds[i]!
    if (!prev || !next) {
      return null
    }
    const isRuntime = parseExecutionHostId(hostId)?.kind === 'runtime'
    const keys = partialReloadKeysBetween(prev, next, { allowMoved: isRuntime })
    if (!keys) {
      return null
    }
    touched.push({ partitionIndex: i, hostId, isRuntime, prev, partition: next, keys })
  }
  return touched
}

export type RuntimeProjectedUpdate = {
  partitionIndex: number
  partition: LoadedWorkspaceLayoutRead
  key: string
  workspace: WorkspaceLayout
}

export type RuntimeSpillUpdate = {
  hostId: WorkspaceSessionPartitionId
  partition: LoadedWorkspaceLayoutRead
  spillKey: string
  workspace: WorkspaceLayout
  slot: number
  oldShare: WorkspaceSurfaces
}

/** Plan incremental updates for one touched key on a runtime:* partition; false forces a full surface rebuild. */
export function planRuntimeIncrementalKey(args: {
  partitionIndex: number
  hostId: WorkspaceSessionPartitionId
  prev: LoadedWorkspaceLayoutRead
  partition: LoadedWorkspaceLayoutRead
  key: string
  workspace: WorkspaceLayout | undefined
  routes: ReadonlyMap<string, WorkspaceSessionPartitionId | null>
  projectedWorkspaces: ReadonlyMap<string, ProjectedWorkspace>
  projectedPartitionByWorktree: ReadonlyMap<string, number>
  assembledFrom: readonly WorkspaceSurfaces[]
  spillIndexByKey: ReadonlyMap<string, number>
  homeOf: (key: string) => WorkspaceSessionPartitionId | null
  existsInOtherPartition: (partitionIndex: number, key: string) => boolean
  addedRuntimeWorktrees: Set<string>
  runtimeProjectedUpdates: RuntimeProjectedUpdate[]
  spillChanges: RuntimeSpillUpdate[]
  routesToDelete: Set<string>
  routesToSet: Map<string, WorkspaceSessionPartitionId | null>
}): boolean {
  const {
    partitionIndex,
    hostId,
    prev,
    partition,
    key,
    workspace,
    routes,
    projectedWorkspaces,
    projectedPartitionByWorktree,
    assembledFrom,
    spillIndexByKey,
    homeOf,
    existsInOtherPartition,
    addedRuntimeWorktrees,
    runtimeProjectedUpdates,
    spillChanges,
    routesToDelete,
    routesToSet
  } = args
  const prevRoute = routes.get(key)
  // A paired server rewriting a legacy local-routed entry stays incremental when its terminal tab/pty topology is unchanged.
  if (prevRoute === LOCAL_EXECUTION_HOST_ID) {
    const prevWorkspace = prev.layout.workspaces[key]
    if (
      !prevWorkspace ||
      !workspace ||
      homeOf(key) !== LOCAL_EXECUTION_HOST_ID ||
      workspace.worktreeId !== prevWorkspace.worktreeId ||
      !sameSpillTerminalSignature(prevWorkspace, workspace)
    ) {
      return false
    }
    const spillKey = spillKeyOf(hostId, key)
    const slot = spillIndexByKey.get(spillKey)
    if (slot !== undefined) {
      spillChanges.push({
        hostId,
        partition,
        spillKey,
        workspace,
        slot,
        oldShare: assembledFrom[slot]!
      })
    }
    return true
  }
  if (!workspace) {
    const prevWorkspace = prev.layout.workspaces[key]
    if (
      prevWorkspace &&
      projectedWorkspaces.get(prevWorkspace.worktreeId)?.key === key &&
      projectedPartitionByWorktree.get(prevWorkspace.worktreeId) === partitionIndex
    ) {
      return false
    }
    if (routes.has(key)) {
      if (existsInOtherPartition(partitionIndex, key)) {
        if (homeOf(key) !== prevRoute) {
          return false
        }
      } else {
        routesToDelete.add(key)
      }
    }
    return true
  }
  const home = homeOf(key)
  if (home === LOCAL_EXECUTION_HOST_ID) {
    return false
  }
  if (routes.has(key) && home !== prevRoute) {
    return false
  }
  if (home === hostId) {
    const prevWorkspace = prev.layout.workspaces[key]
    if (prevWorkspace && prevWorkspace.worktreeId !== workspace.worktreeId) {
      return false
    }
    const existing = projectedWorkspaces.get(workspace.worktreeId)
    const existingPartition = projectedPartitionByWorktree.get(workspace.worktreeId)
    if (!routes.has(key)) {
      if (
        addedRuntimeWorktrees.has(workspace.worktreeId) ||
        (existing && (existingPartition ?? Number.MAX_SAFE_INTEGER) >= partitionIndex)
      ) {
        return false
      }
      if (!existing) {
        addedRuntimeWorktrees.add(workspace.worktreeId)
        runtimeProjectedUpdates.push({ partitionIndex, partition, key, workspace })
      }
      routesToSet.set(key, home)
    } else if (existing?.key === key && existingPartition === partitionIndex) {
      runtimeProjectedUpdates.push({ partitionIndex, partition, key, workspace })
    }
  } else if (!routes.has(key)) {
    routesToSet.set(key, home)
  }
  return true
}

/** Recompute touched spilled runtime shares in-place and append any changed shares to `replaced`. */
export function applyRuntimeSpillChanges(args: {
  spillChanges: readonly RuntimeSpillUpdate[]
  workspaceSurfaces: WorkspaceSurfaceCache
  titles: boolean
  replaced: {
    key: string
    slot: number
    oldShare: WorkspaceSurfaces
    newShare: WorkspaceSurfaces
  }[]
  changedWorktreeIds: string[]
}): void {
  const { spillChanges, workspaceSurfaces, titles, replaced, changedWorktreeIds } = args
  for (const change of spillChanges) {
    const spilledTabIds = new Set(change.oldShare.tabs.map((tab) => tab.tabId))
    const spilledTabs = change.workspace.tabs.filter(
      (tab) => tab.kind === 'terminal' && spilledTabIds.has(tab.entityId)
    )
    const newShare = workspaceSurfaces.updateSpillOne(
      change.hostId,
      change.partition,
      change.spillKey,
      change.workspace,
      spilledTabs,
      titles
    )
    if (newShare !== change.oldShare) {
      replaced.push({
        key: change.spillKey,
        slot: change.slot,
        oldShare: change.oldShare,
        newShare
      })
      changedWorktreeIds.push(change.workspace.worktreeId)
    }
  }
}

/** Commit incremental deletions, additions, and share replacements into tabOwnerByTabId and projectedWorkspaces. */
export function commitIncrementalIndexMutations(args: {
  ownedDeletions: readonly {
    key: string
    partitionIndex: number
    oldShare: WorkspaceSurfaces
  }[]
  ownedAdditions?: readonly {
    key: string
    partitionIndex: number
    partition: LoadedWorkspaceLayoutRead
    workspace: WorkspaceLayout
    newShare: WorkspaceSurfaces
  }[]
  replaced: readonly { key: string; oldShare: WorkspaceSurfaces; newShare: WorkspaceSurfaces }[]
  changedWorktreeIds: string[]
  tabOwnerByTabId: Map<string, string>
  projectedWorkspaces: Map<string, ProjectedWorkspace>
  projectedPartitionByWorktree: Map<string, number>
  worktreeKeyCount: Map<string, number>
  ownedCountByPartition: number[]
  workspaceSurfaces: WorkspaceSurfaceCache
}): void {
  const {
    ownedDeletions,
    ownedAdditions = [],
    replaced,
    changedWorktreeIds,
    tabOwnerByTabId,
    projectedWorkspaces,
    projectedPartitionByWorktree,
    worktreeKeyCount,
    ownedCountByPartition,
    workspaceSurfaces
  } = args
  for (const { key, partitionIndex, oldShare } of ownedDeletions) {
    changedWorktreeIds.push(oldShare.worktreeId)
    for (const tab of oldShare.tabs) {
      if (tabOwnerByTabId.get(tab.tabId) === key) {
        tabOwnerByTabId.delete(tab.tabId)
      }
    }
    projectedWorkspaces.delete(oldShare.worktreeId)
    projectedPartitionByWorktree.delete(oldShare.worktreeId)
    worktreeKeyCount.delete(oldShare.worktreeId)
    ownedCountByPartition[partitionIndex] = Math.max(
      0,
      (ownedCountByPartition[partitionIndex] ?? 0) - 1
    )
    workspaceSurfaces.delete(key)
  }
  for (const { key, partitionIndex, partition, workspace, newShare } of ownedAdditions) {
    changedWorktreeIds.push(newShare.worktreeId)
    for (const tab of newShare.tabs) {
      tabOwnerByTabId.set(tab.tabId, key)
    }
    projectedWorkspaces.set(workspace.worktreeId, {
      key,
      workspace,
      desktopView: partition.desktopView,
      facts: partition.facts
    })
    projectedPartitionByWorktree.set(workspace.worktreeId, partitionIndex)
    worktreeKeyCount.set(newShare.worktreeId, (worktreeKeyCount.get(newShare.worktreeId) ?? 0) + 1)
    ownedCountByPartition[partitionIndex] = (ownedCountByPartition[partitionIndex] ?? 0) + 1
  }
  for (const { key, oldShare, newShare } of replaced) {
    for (const tab of oldShare.tabs) {
      if (tabOwnerByTabId.get(tab.tabId) === key) {
        tabOwnerByTabId.delete(tab.tabId)
      }
    }
    for (const tab of newShare.tabs) {
      tabOwnerByTabId.set(tab.tabId, key)
    }
  }
}
