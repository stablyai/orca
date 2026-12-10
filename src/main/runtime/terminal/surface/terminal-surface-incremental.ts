// Incremental updates for TerminalSurfaceIndex when partitions come from partial reloads.

import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { LoadedWorkspaceLayoutRead } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import type { ProjectedPartition } from './projected-layout-partition'
import type { ProjectedWorkspace } from './projected-workspaces-by-worktree'
import type { WorkspaceSurfaceCache, WorkspaceSurfaces } from './terminal-surface-workspaces'
import {
  addedMatchingPty,
  buildNextAssembledShares,
  removedMatchingHeldTabOrPty,
  type AssembledSurfaces
} from './terminal-surface-splice'
import {
  applyRouteChanges,
  applyRuntimeSpillChanges,
  commitIncrementalIndexMutations,
  planRuntimeIncrementalKey,
  type RuntimeProjectedUpdate,
  type RuntimeSpillUpdate
} from './terminal-surface-incremental-runtime'
import { planOwnedDeletion, resolveTouchedPartitions } from './terminal-surface-incremental-views'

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
  loaded?: readonly (LoadedWorkspaceLayoutRead | null)[]
  views?: readonly (ProjectedPartition | null)[]
  titles: boolean
  projectedFrom?: readonly (LoadedWorkspaceLayoutRead | null)[]
  projectedViews?: readonly (ProjectedPartition | null)[]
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
    loaded,
    views,
    titles,
    routes,
    projectedWorkspaces,
    projectedPartitionByWorktree,
    workspaceSurfaces,
    current,
    homeOf,
    state: {
      assembledFrom,
      shareIndexByKey,
      spillIndexByKey,
      tabOwnerByTabId,
      worktreeKeyCount,
      spillCandidateTabIds,
      spillCandidatePtyIds,
      spillHeldPtyIds
    }
  } = args
  const touched = resolveTouchedPartitions(args)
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
    views
      ? views.some((part, j) => j !== partitionIndex && Boolean(part?.hasWorkspace(key)))
      : (loaded ?? []).some(
          (part, j) =>
            j !== partitionIndex && Boolean(part && Object.hasOwn(part.layout.workspaces, key))
        )
  for (const {
    partitionIndex,
    hostId,
    isRuntime,
    keys,
    readWorkspace,
    readPrevWorkspace
  } of touched) {
    for (const key of keys) {
      const { workspace, read: partition } = readWorkspace(key)
      if (isRuntime) {
        if (
          !planRuntimeIncrementalKey({
            partitionIndex,
            hostId,
            prevWorkspace: readPrevWorkspace(key),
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
      if (!workspace || !partition) {
        if (
          !planOwnedDeletion({
            key,
            hostId,
            slot,
            elsewhere: existsInOtherPartition(partitionIndex, key),
            assembledFrom,
            routes,
            spillCandidateTabIds,
            spillCandidatePtyIds,
            worktreeKeyCount,
            homeOf,
            ownedDeletions,
            routesToDelete
          })
        ) {
          return null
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
