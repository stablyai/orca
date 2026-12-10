// Shared helpers for TerminalSurfaceIndex incremental updates.

import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { LoadedWorkspaceLayoutRead } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import type { ProjectedPartition } from './projected-layout-partition'
import { collectTouchedPartitionViews } from './projected-partition-workspace-read'
import {
  collectTouchedPartitions,
  type TouchedPartition
} from './terminal-surface-incremental-runtime'
import { shareMatchesHeldTabOrPty } from './terminal-surface-splice'
import type { WorkspaceSurfaces } from './terminal-surface-workspaces'

export function resolveTouchedPartitions(args: {
  hostIds: readonly WorkspaceSessionPartitionId[]
  projectedHostIds: readonly WorkspaceSessionPartitionId[]
  views?: readonly (ProjectedPartition | null)[]
  projectedViews?: readonly (ProjectedPartition | null)[]
  loaded?: readonly (LoadedWorkspaceLayoutRead | null)[]
  projectedFrom?: readonly (LoadedWorkspaceLayoutRead | null)[]
}): TouchedPartition[] | null {
  if (args.views && args.projectedViews) {
    return collectTouchedPartitionViews(
      args.hostIds,
      args.projectedHostIds,
      args.views,
      args.projectedViews
    )
  }
  if (args.loaded && args.projectedFrom) {
    return collectTouchedPartitions(
      args.hostIds,
      args.projectedHostIds,
      args.loaded,
      args.projectedFrom
    )
  }
  return null
}

export function planOwnedDeletion(args: {
  key: string
  hostId: WorkspaceSessionPartitionId
  slot: number | undefined
  elsewhere: boolean
  assembledFrom: readonly WorkspaceSurfaces[]
  routes: ReadonlyMap<string, WorkspaceSessionPartitionId | null>
  spillCandidateTabIds: ReadonlySet<string>
  spillCandidatePtyIds: ReadonlySet<string>
  worktreeKeyCount: ReadonlyMap<string, number>
  homeOf: (key: string) => WorkspaceSessionPartitionId | null
  ownedDeletions: { key: string; slot: number; oldShare: WorkspaceSurfaces }[]
  routesToDelete: Set<string>
}): boolean {
  const {
    key,
    hostId,
    slot,
    elsewhere,
    assembledFrom,
    routes,
    spillCandidateTabIds,
    spillCandidatePtyIds,
    worktreeKeyCount,
    homeOf,
    ownedDeletions,
    routesToDelete
  } = args
  if (slot !== undefined) {
    const oldShare = assembledFrom[slot]!
    if (
      routes.get(key) !== hostId ||
      (elsewhere && homeOf(key) !== hostId) ||
      shareMatchesHeldTabOrPty(oldShare, spillCandidateTabIds, spillCandidatePtyIds) ||
      (worktreeKeyCount.get(oldShare.worktreeId) ?? 0) > 1
    ) {
      return false
    }
    ownedDeletions.push({ key, slot, oldShare })
    if (!elsewhere) {
      routesToDelete.add(key)
    }
    return true
  }
  if (routes.has(key)) {
    if (elsewhere) {
      if (homeOf(key) !== routes.get(key)) {
        return false
      }
    } else {
      routesToDelete.add(key)
    }
  }
  return true
}
