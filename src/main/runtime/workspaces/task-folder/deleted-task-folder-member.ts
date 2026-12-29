import path from 'node:path'
import type { TaskFolderMemberCheckout } from '#shared/project/task-folder/task-folder-types'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import { isDeletedFromExistingFolder } from '../../../filesystem/known-sibling-mount-proof'
import {
  assertPathContainedWithoutIntermediateSymlinks,
  assertRealTaskFolderRoot
} from './task-folder-symlink'

/** Proves neither a checkout nor a source repository is left, so an unforced delete loses nothing.
 *  Never the primary repository: removing the workspace runs Git in it. Any doubt is `false`. */
export async function isTaskFolderMemberDeleted(
  member: TaskFolderMemberCheckout,
  { taskFolderRoot, worktreeId }: { taskFolderRoot?: string; worktreeId?: string }
): Promise<boolean> {
  const primary = worktreeId ? splitWorktreeIdForFilesystem(worktreeId) : null
  if (
    !taskFolderRoot ||
    !primary ||
    member.kind !== 'git' ||
    member.repoId === primary.repoId ||
    path.resolve(member.checkoutPath) === path.resolve(primary.worktreePath) ||
    !(await isDeletedFromExistingFolder(member.checkoutPath)) ||
    !(await isDeletedFromExistingFolder(member.sourcePath))
  ) {
    return false
  }
  const root = await assertRealTaskFolderRoot(taskFolderRoot).catch(() => null)
  return (
    root !== null &&
    (await assertPathContainedWithoutIntermediateSymlinks(root, member.checkoutPath))
  )
}
