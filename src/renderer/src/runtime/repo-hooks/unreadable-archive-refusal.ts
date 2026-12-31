import { errorMessage } from '#shared/errors/error-message'
import type { Worktree } from '#shared/worktree/types'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { ARCHIVE_HOOK_UNREADABLE_REMOVAL_ERROR } from '#shared/worktree/removal/archive-hook-removal-gate'

/** Kept workspaces and when the user was told. Never cleared, so a later Force Delete is not refused again. */
const toldAt = new Map<string, number>()
/** A delete this soon is the second click of a double click, made before the message was read. */
const TIME_TO_READ_MS = 1_000

type WorktreeRow = Pick<Worktree, 'id' | 'hostId' | 'instanceId'> &
  Partial<Pick<Worktree, 'identity' | 'repoId'>>

export function unreadableArchiveKey(row: WorktreeRow): string {
  return `${getWorktreeHostIdentity(row)}|${row.instanceId ?? row.identity?.instanceId ?? ''}`
}

export function refuseUnreadableArchiveOnce(key: string, deleteStartedAt: number): void {
  const told = toldAt.get(key)
  if (told === undefined || deleteStartedAt - told < TIME_TO_READ_MS) {
    toldAt.set(key, told ?? performance.now())
    throw new Error(ARCHIVE_HOOK_UNREADABLE_REMOVAL_ERROR)
  }
}

/** The host refuses when the file broke after the window's check. */
export function rememberHostUnreadableRefusal(key: string, error: unknown): void {
  if (errorMessage(error).includes(ARCHIVE_HOOK_UNREADABLE_REMOVAL_ERROR)) {
    toldAt.set(key, performance.now())
  }
}

/** Parents kept for a child of the same project refused in this delete go together with it next time. */
export function shareUnreadableRefusal(
  children: readonly WorktreeRow[],
  parent: WorktreeRow,
  deleteStartedAt: number
): void {
  const isRefused = (child: WorktreeRow) =>
    (toldAt.get(unreadableArchiveKey(child)) ?? -1) >= deleteStartedAt &&
    child.hostId === parent.hostId &&
    child.repoId === parent.repoId
  if (children.some(isRefused)) {
    toldAt.set(unreadableArchiveKey(parent), performance.now())
  }
}
