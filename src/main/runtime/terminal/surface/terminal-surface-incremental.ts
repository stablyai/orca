// Incremental updates for TerminalSurfaceIndex when partitions come from partial reloads.

import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { LoadedWorkspaceLayoutRead } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import type { ProjectedWorkspace } from './projected-workspaces-by-worktree'
import type { WorkspaceSurfaceCache, WorkspaceSurfaces } from './terminal-surface-workspaces'
import type { AssembledSurfaces } from './terminal-surface-splice'
import { buildNextAssembledShares, shareMatchesHeldTabOrPty } from './terminal-surface-splice-plan'
import {
  applyRouteChanges,
  applyRuntimeSpillChanges,
  collectTouchedPartitions,
  commitIncrementalIndexMutations,
  planRuntimeIncrementalKey,
  type RuntimeProjectedUpdate,
  type RuntimeSpillUpdate
} from './terminal-surface-incremental-runtime'
import {
  computeOwnedReplacementsAndAdditions,
  mergeRouteChangedPartitions,
  planAbsentOwnedKey,
  recordProjectedUpdates,
  type OwnedChangeItem,
  type PendingAdditionItem
} from './terminal-surface-incremental-plan'

export type IncrementalSurfaceState = {
  assembledFrom: readonly WorkspaceSurfaces[]
  shareIndexByKey: Map<string, number>
  spillIndexByKey: Map<string, number>
  tabOwnerByTabId: Map<string, string>
  worktreeKeyCount: Map<string, number>
  ownedCountByPartition: number[]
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
  routeChangedKeys?: ReadonlySet<string>
  projectedWorkspaces: Map<string, ProjectedWorkspace>
  projectedPartitionByWorktree: Map<string, number>
  workspaceSurfaces: WorkspaceSurfaceCache
  state: IncrementalSurfaceState
  current: AssembledSurfaces
  homeOf: (key: string) => WorkspaceSessionPartitionId | null
}

/** Update partially reloaded workspaces (modifications, pure deletions, tail-appended additions, and scoped route removals); null when full rebuild is required. */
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
    routeChangedKeys,
    projectedWorkspaces,
    projectedPartitionByWorktree,
    workspaceSurfaces,
    state,
    current,
    homeOf
  } = args
  const {
    assembledFrom,
    shareIndexByKey,
    spillIndexByKey,
    tabOwnerByTabId,
    worktreeKeyCount,
    ownedCountByPartition,
    spillCandidateTabIds,
    spillCandidatePtyIds
  } = state
  const touched = collectTouchedPartitions(hostIds, projectedHostIds, loaded, projectedFrom)
  if (
    !touched ||
    !mergeRouteChangedPartitions({
      touched,
      hostIds,
      loaded,
      projectedFrom,
      routes,
      shareIndexByKey,
      routeChangedKeys
    })
  ) {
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
  const ownedChanges: OwnedChangeItem[] = []
  const runtimeProjectedUpdates: RuntimeProjectedUpdate[] = []
  const spillChanges: RuntimeSpillUpdate[] = []
  const ownedDeletions: {
    key: string
    partitionIndex: number
    slot: number
    oldShare: WorkspaceSurfaces
  }[] = []
  const pendingAdditions: PendingAdditionItem[] = []
  const routesToDelete = new Set<string>()
  const routesToSet = new Map<string, WorkspaceSessionPartitionId | null>()
  const addedRuntimeWorktrees = new Set<string>()
  const addedOwnedWorktrees = new Set<string>()
  const deletedWorktrees = new Set<string>()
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
        if (
          !planAbsentOwnedKey({
            key,
            partitionIndex,
            hostId,
            slot,
            elsewhere: existsInOtherPartition(partitionIndex, key),
            routes,
            state,
            homeOf,
            ownedDeletions,
            deletedWorktrees,
            routesToDelete
          })
        ) {
          return null
        }
        continue
      }
      const home = homeOf(key)
      const prevRoute = routes.get(key)
      if (slot !== undefined && prevRoute === hostId && home !== hostId) {
        const oldShare = assembledFrom[slot]!
        if (
          shareMatchesHeldTabOrPty(oldShare, spillCandidateTabIds, spillCandidatePtyIds) ||
          (worktreeKeyCount.get(oldShare.worktreeId) ?? 0) > 1
        ) {
          return null
        }
        ownedDeletions.push({ key, partitionIndex, slot, oldShare })
        deletedWorktrees.add(oldShare.worktreeId)
        routesToSet.set(key, home)
        continue
      }
      if (slot === undefined && home === hostId) {
        if (
          Object.hasOwn(prev.layout.workspaces, key) ||
          (worktreeKeyCount.get(workspace.worktreeId) ?? 0) > 0 ||
          addedOwnedWorktrees.has(workspace.worktreeId) ||
          deletedWorktrees.has(workspace.worktreeId)
        ) {
          return null
        }
        addedOwnedWorktrees.add(workspace.worktreeId)
        routesToSet.set(key, hostId)
        pendingAdditions.push({ key, partitionIndex, hostId, partition, workspace })
        continue
      }
      if (home !== hostId) {
        if (!routes.has(key) || prevRoute !== home) {
          routesToSet.set(key, home)
        }
        continue
      }
      if (prevRoute !== hostId) {
        return null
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
  const planned = computeOwnedReplacementsAndAdditions({
    ownedChanges,
    pendingAdditions,
    titles,
    workspaceSurfaces,
    state
  })
  if (!planned) {
    return null
  }
  const { replaced, ownedAdditions } = planned
  const changedWorktreeIds: string[] = []
  applyRuntimeSpillChanges({
    spillChanges,
    workspaceSurfaces,
    titles,
    replaced,
    changedWorktreeIds
  })
  recordProjectedUpdates({
    ownedChanges,
    runtimeProjectedUpdates,
    projectedWorkspaces,
    projectedPartitionByWorktree,
    changedWorktreeIds
  })
  const nextRoutes = applyRouteChanges(routes, routesToDelete, routesToSet)
  if (ownedDeletions.length === 0 && ownedAdditions.length === 0 && replaced.length === 0) {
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
    ownedAdditions,
    replaced,
    changedWorktreeIds,
    tabOwnerByTabId,
    projectedWorkspaces,
    projectedPartitionByWorktree,
    worktreeKeyCount,
    ownedCountByPartition,
    workspaceSurfaces
  })
  return {
    ...buildNextAssembledShares({
      current,
      assembledFrom,
      shareIndexByKey,
      spillIndexByKey,
      replaced,
      ownedDeletions,
      ownedAdditions
    }),
    routes: nextRoutes,
    changedWorktreeIds
  }
}
