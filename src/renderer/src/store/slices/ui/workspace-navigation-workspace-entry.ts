import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  composeWorktreeHostIdentity,
  hostWorktreeTarget,
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '#shared/worktree/host-qualified-identity'
import { worktreeOwnerHostIds } from '@/lib/workspace/ownership/workspace-catalog-owner-index'
import { selectWorkspaceByHostTarget } from '@/store/workspaces/selection/workspace-host-target'
import { findKnownWorktreeById } from '../worktrees/listing/detected-worktree-meta'

type KnownWorktreeState = Parameters<typeof findKnownWorktreeById>[0]

/** `requestedHostId` only picks the copy: callers name one host in several ways, so its row spells the entry. */
export function workspaceHistoryEntry(
  state: KnownWorktreeState,
  worktreeId: string,
  requestedHostId?: ExecutionHostId | null
): string {
  const row = findKnownWorktreeById(state, worktreeId, requestedHostId ?? undefined)
  // A row without a host stays a bare ID, which the sidebar still highlights after replay.
  const hostId = row
    ? row.hostId &&
      (worktreeOwnerHostIds(row).find(
        (id) =>
          selectWorkspaceByHostTarget(state, hostWorktreeTarget({ id: worktreeId, hostId: id })) ===
          row
      ) ??
        requestedHostId)
    : requestedHostId
  return hostId ? composeWorktreeHostIdentity(hostId, worktreeId) : worktreeId
}

/** An entry whose row names no host is a bare workspace ID. */
export function readWorkspaceHistoryEntry(entry: string): {
  worktreeId: string
  executionHostId: ExecutionHostId | undefined
} {
  const executionHostId = getExecutionHostIdFromWorktreeHostIdentity(entry)
  return {
    worktreeId: executionHostId ? getWorktreeIdFromHostIdentity(entry) : entry,
    executionHostId
  }
}

export function workspaceHistoryEntryMatches(
  state: KnownWorktreeState,
  entry: unknown,
  worktreeId: string | null,
  executionHostId?: ExecutionHostId | null
): boolean {
  if (typeof entry !== 'string' || worktreeId === null) {
    return false
  }
  const target = readWorkspaceHistoryEntry(entry)
  return (
    target.worktreeId === worktreeId &&
    workspaceHistoryEntry(state, worktreeId, target.executionHostId) ===
      workspaceHistoryEntry(state, worktreeId, executionHostId)
  )
}
