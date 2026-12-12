import path from 'node:path'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { TaskFolderMemberCheckout } from '../../../../shared/project/task-folder/task-folder-types'
import { readWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'

/** The anchor checkout, when it has one, and the Git companions its removal deletes. Folder companions are links whose
 * targets stay, so they are left out. */
export function removedCheckoutPaths(
  anchorCheckoutPath: string,
  members: readonly TaskFolderMemberCheckout[] | undefined
): string[] {
  const anchor = anchorCheckoutPath ? path.resolve(anchorCheckoutPath) : null
  const companions = (members ?? [])
    .filter((member) => member.kind === 'git' && path.resolve(member.checkoutPath) !== anchor)
    .map((member) => member.checkoutPath)
  return anchorCheckoutPath ? [anchorCheckoutPath, ...companions] : companions
}

/** Reads the companions from the workspace's stored metadata, as the companion cleanup after the anchor does. */
export function storedRemovedCheckoutPaths(
  store: Parameters<typeof readWorktreeMetaForHost>[0],
  worktreeId: string,
  anchorCheckoutPath: string,
  hostId: ExecutionHostId
): string[] {
  const meta = readWorktreeMetaForHost(store, worktreeId, hostId)
  return removedCheckoutPaths(anchorCheckoutPath, meta?.taskFolderMembers)
}
