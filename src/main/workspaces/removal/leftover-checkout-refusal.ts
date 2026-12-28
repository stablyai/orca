import { unregisteredFolderRefusal } from '#shared/worktree/removal/removal'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import { removesInBackground } from './worktree-background-removal'
import {
  canCleanupUnregisteredOrcaWorktreeDirectory,
  ORPHANED_WORKTREE_DIRECTORY_MESSAGE
} from './worktree-removal-safety'

/** Offers Force Delete only where it works: with a failed-removal record, or on a folder Orca created. */
export function leftoverCheckoutRefusal(
  worktreePath: string,
  options: { wslDistro?: string },
  meta: WorktreeMeta | undefined
): Error {
  return removesInBackground(worktreePath, options) ||
    canCleanupUnregisteredOrcaWorktreeDirectory({ meta })
    ? new Error(ORPHANED_WORKTREE_DIRECTORY_MESSAGE)
    : unregisteredFolderRefusal(worktreePath)
}
