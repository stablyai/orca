// Incremental updates for TerminalSurfaceIndex when partitions come from partial reloads.

import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { LoadedWorkspaceLayoutRead } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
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
  applyRuntimeSpillChanges,
  collectTouchedPartitions,
  commitIncrementalIndexMutations,
  planRuntimeIncrementalKey,
  type RuntimeProjectedUpdate,
  type RuntimeSpillUpdate
} from './terminal-surface-incremental-runtime'

export type IncrementalSurfaceState = {
  assembledFrom: readonly WorkspaceSurfaces[]
  shareIndexByKey: Map<string, number>
  spillIndexByKey: Map<string, number>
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
  spillIndexByKey: Map<string, number>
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
      spillIndexByKey,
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
      spillIndexByKey,
      routes: null,
      changedWorktreeIds: []
    }
  }
  const ownedChanges: (RuntimeProjectedUpdate & {
    hostId: WorkspaceSessionPartitionId
    slot: number
    oldShare: WorkspaceSurfaces
  })[] = []
  const runtimeProjectedUpdates: RuntimeProjectedUpdate[] = []
  const spillChanges: RuntimeSpillUpdate[] = []
  const ownedDeletions: {
    key: string
    slot: number
    oldShare: WorkspaceSurfaces
  }[] = []
  const routesToDelete = new Set<string>()
  const routesToSet = new Map<string, WorkspaceSessionPartitionId | null>()
  const addedRuntimeWorktrees = new Set<string>()
  const existsInOtherPartition = (partitionIndex: number, key: string): boolean =>
    loaded.some(
      (part, j) =>
        j !== partitionIndex && Boolean(part && Object.hasOwn(part.layout.workspaces, key))
    )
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
            assembledFrom,
            spillIndexByKey,
            homeOf,
            existsInOtherPartition,
            addedRuntimeWorktrees,
            runtimeProjectedUpdates,
            spillChanges,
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
          const oldShare = assembledFrom[slot]!
          if (
            routes.get(key) !== hostId ||
            (elsewhere && homeOf(key) !== hostId) ||
            shareMatchesHeldTabOrPty(oldShare, spillCandidateTabIds, spillCandidatePtyIds) ||
            (worktreeKeyCount.get(oldShare.worktreeId) ?? 0) > 1
          ) {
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
      const oldShare = slot !== undefined ? assembledFrom[slot] : undefined
      if (!oldShare || workspace.worktreeId !== oldShare.worktreeId) {
        return null
      }
      ownedChanges.push({
        partitionIndex,
        hostId,
        partition,
        key,
        workspace,
        slot: slot!,
        oldShare
      })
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
  applyRuntimeSpillChanges({
    spillChanges,
    workspaceSurfaces,
    titles,
    replaced,
    changedWorktreeIds
  })
  const recordProjected = (u: RuntimeProjectedUpdate): void => {
    const { desktopView, facts } = u.partition
    projectedWorkspaces.set(u.workspace.worktreeId, {
      key: u.key,
      workspace: u.workspace,
      desktopView,
      facts
    })
    projectedPartitionByWorktree.set(u.workspace.worktreeId, u.partitionIndex)
  }
  for (const u of ownedChanges) {
    changedWorktreeIds.push(u.workspace.worktreeId)
    if (projectedWorkspaces.get(u.workspace.worktreeId)?.key === u.key) {
      recordProjected(u)
    }
  }
  runtimeProjectedUpdates.forEach(recordProjected)
  const nextRoutes = applyRouteChanges(routes, routesToDelete, routesToSet)
  if (ownedDeletions.length === 0 && replaced.length === 0) {
    return {
      current,
      assembledFrom,
      shareIndexByKey,
      spillIndexByKey,
      routes: nextRoutes,
      changedWorktreeIds
    }
  }
  commitIncrementalIndexMutations({
    ownedDeletions,
    replaced,
    changedWorktreeIds,
    tabOwnerByTabId,
    projectedWorkspaces,
    projectedPartitionByWorktree,
    worktreeKeyCount,
    workspaceSurfaces
  })
  return {
    ...buildNextAssembledShares({
      current,
      assembledFrom,
      shareIndexByKey,
      spillIndexByKey,
      replaced,
      ownedDeletions
    }),
    routes: nextRoutes,
    changedWorktreeIds
  }
}
