// Incremental updates for TerminalSurfaceIndex when partitions come from partial reloads.

import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { LoadedWorkspaceLayoutRead } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import type { WorkspaceLayout } from '../../../../shared/workspace-layout/workspace-layout-model'
import type { ProjectedWorkspace } from './projected-workspaces-by-worktree'
import type { WorkspaceSurfaceCache, WorkspaceSurfaces } from './terminal-surface-workspaces'
import {
  addedMatchingPty,
  buildNextAssembledShares,
  removedMatchingHeldTabOrPty,
  shareMatchesHeldTabOrPty,
  type AssembledSurfaces
} from './terminal-surface-splice'
import {
  applyRouteChanges,
  collectTouchedPartitions,
  planRuntimeIncrementalKey,
  type RuntimeProjectedUpdate
} from './terminal-surface-incremental-runtime'

export type IncrementalSurfaceState = {
  assembledFrom: readonly WorkspaceSurfaces[]
  shareIndexByKey: Map<string, number>
  tabOwnerByTabId: Map<string, string>
  worktreeKeyCount: Map<string, number>
  spillCandidateTabIds: Set<string>
  spillCandidatePtyIds: Set<string>
  spillHeldPtyIds: Set<string>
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

/** Update only partially reloaded workspaces (including pure deletions); null when any workspace added, moved, re-routed, or collided on a tab id. */
export function applyIncrementalSurfaceUpdate(args: IncrementalSurfaceUpdateArgs): {
  current: AssembledSurfaces
  assembledFrom: readonly WorkspaceSurfaces[]
  shareIndexByKey: Map<string, number>
  routes: Map<string, WorkspaceSessionPartitionId | null> | null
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
    state: {
      assembledFrom,
      shareIndexByKey,
      tabOwnerByTabId,
      worktreeKeyCount,
      spillCandidateTabIds,
      spillCandidatePtyIds,
      spillHeldPtyIds
    },
    current,
    homeOf
  } = args
  const touched = collectTouchedPartitions(hostIds, projectedHostIds, loaded, projectedFrom)
  if (!touched) {
    return null
  }
  if (touched.length === 0) {
    return {
      current,
      assembledFrom,
      shareIndexByKey,
      routes: null,
      changedWorktreeIds: []
    }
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
  const runtimeProjectedUpdates: RuntimeProjectedUpdate[] = []
  const ownedDeletions: {
    key: string
    slot: number
    oldShare: WorkspaceSurfaces
  }[] = []
  const routesToDelete = new Set<string>()
  const routesToSet = new Map<string, WorkspaceSessionPartitionId | null>()
  const addedRuntimeWorktrees = new Set<string>()
  const existsInOtherPartition = (partitionIndex: number, key: string): boolean => {
    for (let j = 0; j < loaded.length; j++) {
      if (j !== partitionIndex && loaded[j] && Object.hasOwn(loaded[j]!.layout.workspaces, key)) {
        return true
      }
    }
    return false
  }
  for (const { partitionIndex, hostId, isRuntime, prev, partition, keys } of touched) {
    for (const key of keys) {
      const workspace = partition.layout.workspaces[key]
      if (isRuntime) {
        if (
          !planRuntimeIncrementalKey({
            partitionIndex,
            hostId,
            prev,
            partition,
            key,
            workspace,
            routes,
            projectedWorkspaces,
            projectedPartitionByWorktree,
            homeOf,
            existsInOtherPartition,
            addedRuntimeWorktrees,
            runtimeProjectedUpdates,
            routesToDelete,
            routesToSet
          })
        ) {
          return null
        }
        continue
      }
      const slot = shareIndexByKey.get(key)
      if (!workspace) {
        const elsewhere = existsInOtherPartition(partitionIndex, key)
        if (slot !== undefined) {
          if (routes.get(key) !== hostId) {
            return null
          }
          if (elsewhere && homeOf(key) !== hostId) {
            return null
          }
          const oldShare = assembledFrom[slot]!
          if (shareMatchesHeldTabOrPty(oldShare, spillCandidateTabIds, spillCandidatePtyIds)) {
            return null
          }
          if ((worktreeKeyCount.get(oldShare.worktreeId) ?? 0) > 1) {
            return null
          }
          ownedDeletions.push({ key, slot, oldShare })
          if (!elsewhere) {
            routesToDelete.add(key)
          }
          continue
        }
        if (routes.has(key)) {
          if (elsewhere) {
            if (homeOf(key) !== routes.get(key)) {
              return null
            }
          } else {
            routesToDelete.add(key)
          }
        }
        continue
      }
      const home = homeOf(key)
      if (home !== routes.get(key)) {
        return null
      }
      if (home !== hostId) {
        continue
      }
      if (slot === undefined) {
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
      if (
        removedMatchingHeldTabOrPty(
          change.oldShare,
          newShare,
          spillCandidateTabIds,
          spillCandidatePtyIds
        ) ||
        addedMatchingPty(change.oldShare, newShare, spillHeldPtyIds)
      ) {
        // Dropping/adding a tab or pty overlapping runtime spill candidates can unmask or shadow a spill.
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
  for (const { partitionIndex, partition, key, workspace } of runtimeProjectedUpdates) {
    projectedWorkspaces.set(workspace.worktreeId, {
      key,
      workspace,
      desktopView: partition.desktopView,
      facts: partition.facts
    })
    projectedPartitionByWorktree.set(workspace.worktreeId, partitionIndex)
  }
  const nextRoutes = applyRouteChanges(routes, routesToDelete, routesToSet)
  if (ownedDeletions.length === 0 && replaced.length === 0) {
    return {
      current,
      assembledFrom,
      shareIndexByKey,
      routes: nextRoutes,
      changedWorktreeIds
    }
  }
  for (const { key, oldShare } of ownedDeletions) {
    changedWorktreeIds.push(oldShare.worktreeId)
    for (const tab of oldShare.tabs) {
      if (tabOwnerByTabId.get(tab.tabId) === key) {
        tabOwnerByTabId.delete(tab.tabId)
      }
    }
    projectedWorkspaces.delete(oldShare.worktreeId)
    projectedPartitionByWorktree.delete(oldShare.worktreeId)
    worktreeKeyCount.delete(oldShare.worktreeId)
    workspaceSurfaces.delete(key)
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
  return {
    ...buildNextAssembledShares({
      current,
      assembledFrom,
      shareIndexByKey,
      replaced,
      ownedDeletions
    }),
    routes: nextRoutes,
    changedWorktreeIds
  }
}
