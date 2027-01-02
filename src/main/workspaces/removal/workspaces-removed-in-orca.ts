import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { DetectedWorktreeListResult } from '#shared/worktree/types'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'

// Workspaces the user removed in this run, by host: a scan that omits one of these does prove it gone.
const removedByHost = new Map<ExecutionHostId, Map<string, WorkspaceRemovalNote>>()

export type WorkspaceRemovalNote = {
  /** No dialog here asked about unsaved text, as with the command line, the phone or another computer. */
  unsavedTextUnasked?: boolean
}

export function noteWorkspaceRemovedInOrca(
  worktreeId: string,
  hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID,
  note: WorkspaceRemovalNote = {}
): void {
  const removed = removedByHost.get(hostId) ?? new Map()
  removed.set(worktreeId, note)
  removedByHost.set(hostId, removed)
}

/** Paths are reused: a workspace listed again is a new one. */
export function forgetWorkspacesRemovedInOrca(
  hostId: ExecutionHostId,
  listedIds: Iterable<string>
): void {
  const removed = removedByHost.get(hostId)
  for (const id of removed ? listedIds : []) {
    removed?.delete(id)
  }
}

export function wasWorkspaceRemovedInOrca(hostId: ExecutionHostId, worktreeId: string): boolean {
  return removedByHost.get(hostId)?.has(worktreeId) === true
}

export function wasRemovedWithoutAskingAboutText(
  hostId: ExecutionHostId,
  worktreeId: string
): boolean {
  return removedByHost.get(hostId)?.get(worktreeId)?.unsavedTextUnasked === true
}

/** Tells the windows which absences are the user's own removals. */
export function withWorkspacesRemovedInOrca(
  hostId: ExecutionHostId,
  result: DetectedWorktreeListResult
): DetectedWorktreeListResult {
  const removedInOrca = [...(removedByHost.get(hostId)?.keys() ?? [])].filter(
    (id) => getRepoIdFromWorktreeId(id) === result.repoId
  )
  return removedInOrca.length > 0 ? { ...result, removedInOrca } : result
}
