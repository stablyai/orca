import { errorMessage } from '#shared/errors/error-message'
import type { Worktree } from '#shared/worktree/types'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { ARCHIVE_HOOK_UNREADABLE_REMOVAL_ERROR } from '#shared/worktree/removal/archive-hook-removal-gate'

/** Kept workspaces the user was told about. Never cleared, so a later Force Delete is not refused again. */
const told = new Set<string>()

type WorktreeRow = Pick<Worktree, 'id' | 'hostId' | 'instanceId'> &
  Partial<Pick<Worktree, 'identity' | 'repoId'>>

export function unreadableArchiveKey(row: WorktreeRow): string {
  return `${getWorktreeHostIdentity(row)}|${row.instanceId ?? row.identity?.instanceId ?? ''}`
}

export function refuseUnreadableArchiveOnce(key: string): void {
  if (!told.has(key)) {
    told.add(key)
    throw new Error(ARCHIVE_HOOK_UNREADABLE_REMOVAL_ERROR)
  }
}

/** The host refuses when the file broke after the window's check. */
export function rememberHostUnreadableRefusal(key: string, error: unknown): void {
  if (errorMessage(error).includes(ARCHIVE_HOOK_UNREADABLE_REMOVAL_ERROR)) {
    told.add(key)
  }
}

/** Parents kept for a refused child of the same project are deleted together with it next time. */
export function shareUnreadableRefusal(
  children: readonly WorktreeRow[],
  parent: WorktreeRow
): void {
  const isRefused = (child: WorktreeRow) =>
    told.has(unreadableArchiveKey(child)) &&
    child.hostId === parent.hostId &&
    child.repoId === parent.repoId
  if (children.some(isRefused)) {
    told.add(unreadableArchiveKey(parent))
  }
}
