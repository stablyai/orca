import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  composeWorktreeHostIdentity,
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '#shared/worktree/host-qualified-identity'

export function workspaceHistoryEntry(
  worktreeId: string,
  executionHostId?: ExecutionHostId | null
): string {
  return executionHostId ? composeWorktreeHostIdentity(executionHostId, worktreeId) : worktreeId
}

/** Old history seeds may still be a bare workspace ID. */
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
    (!target.executionHostId || !executionHostId || target.executionHostId === executionHostId)
  )
}
