// Plans what one saved workspace of a local or SSH host means for the terminal surface index.

import type { WorkspaceSessionPartitionId } from '#shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceLayout } from '#shared/workspace-layout/workspace-layout-model'
import type { WorkspaceSurfaces } from './terminal-surface-workspaces'
import type { IncrementalSurfaceState } from './terminal-surface-incremental'
import type { OwnedChangeItem, PendingAdditionItem } from './terminal-surface-incremental-plan'
import type { TouchedPartition } from './terminal-surface-incremental-runtime'
import { shareMatchesHeldTabOrPty } from './terminal-surface-splice-plan'

export type OwnedDeletionItem = {
  key: string
  partitionIndex: number
  slot: number
  oldShare: WorkspaceSurfaces
}

type OwnedKeyPlan = {
  routes: ReadonlyMap<string, WorkspaceSessionPartitionId | null>
  state: IncrementalSurfaceState
  homeOf: (key: string) => WorkspaceSessionPartitionId | null
  ownedChanges: OwnedChangeItem[]
  ownedDeletions: OwnedDeletionItem[]
  pendingAdditions: PendingAdditionItem[]
  routesToSet: Map<string, WorkspaceSessionPartitionId | null>
  addedOwnedWorktrees: Set<string>
  deletedWorktrees: Set<string>
}

/** Plans a workspace the host's layout holds; false when only a full rebuild can place it. */
export function planPresentOwnedKey(
  key: string,
  workspace: WorkspaceLayout,
  slot: number | undefined,
  touched: TouchedPartition,
  plan: OwnedKeyPlan
): boolean {
  const { hostId } = touched
  const home = plan.homeOf(key)
  const prevRoute = plan.routes.get(key)
  if (slot !== undefined && prevRoute === hostId && home !== hostId) {
    return planMoveToOtherHost(key, slot, home, touched, plan)
  }
  if (slot === undefined && home === hostId) {
    return planArrival(key, workspace, touched, plan)
  }
  if (home !== hostId) {
    if (!plan.routes.has(key) || prevRoute !== home) {
      plan.routesToSet.set(key, home)
    }
    return true
  }
  return prevRoute === hostId && planUpdateInPlace(key, workspace, slot, touched, plan)
}

function planMoveToOtherHost(
  key: string,
  slot: number,
  home: WorkspaceSessionPartitionId | null,
  { partitionIndex }: TouchedPartition,
  { state, ownedDeletions, deletedWorktrees, routesToSet }: OwnedKeyPlan
): boolean {
  const oldShare = state.assembledFrom[slot]!
  if (
    shareMatchesHeldTabOrPty(oldShare, state.spillCandidateTabIds, state.spillCandidatePtyIds) ||
    (state.worktreeKeyCount.get(oldShare.worktreeId) ?? 0) > 1
  ) {
    return false
  }
  ownedDeletions.push({ key, partitionIndex, slot, oldShare })
  deletedWorktrees.add(oldShare.worktreeId)
  routesToSet.set(key, home)
  return true
}

/** A workspace not shown yet; another key for the same worktree needs the full rebuild. */
function planArrival(
  key: string,
  workspace: WorkspaceLayout,
  { partitionIndex, hostId, prev, partition }: TouchedPartition,
  { state, pendingAdditions, routesToSet, addedOwnedWorktrees, deletedWorktrees }: OwnedKeyPlan
): boolean {
  if (
    Object.hasOwn(prev.layout.workspaces, key) ||
    (state.worktreeKeyCount.get(workspace.worktreeId) ?? 0) > 0 ||
    addedOwnedWorktrees.has(workspace.worktreeId) ||
    deletedWorktrees.has(workspace.worktreeId)
  ) {
    return false
  }
  addedOwnedWorktrees.add(workspace.worktreeId)
  routesToSet.set(key, hostId)
  pendingAdditions.push({ key, partitionIndex, hostId, partition, workspace })
  return true
}

function planUpdateInPlace(
  key: string,
  workspace: WorkspaceLayout,
  slot: number | undefined,
  { partitionIndex, hostId, partition }: TouchedPartition,
  { state, ownedChanges }: OwnedKeyPlan
): boolean {
  const oldShare = slot !== undefined ? state.assembledFrom[slot] : undefined
  if (!oldShare || workspace.worktreeId !== oldShare.worktreeId) {
    return false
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
  return true
}
