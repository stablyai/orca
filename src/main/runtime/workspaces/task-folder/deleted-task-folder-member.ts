import { realpath } from 'node:fs/promises'
import path from 'node:path'
import type { TaskFolderMemberCheckout } from '#shared/project/task-folder/task-folder-types'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import {
  isDeletedFromExistingFolder,
  isPathMissing,
  isProbeableLocalPath
} from '../../../filesystem/known-sibling-mount-proof'
import { findRegisteredWorktreeAtPath } from '../../../git/worktrees/creation/worktree-registered-at-path'
import { runTaskFolderGit } from './task-folder-git'
import {
  assertPathContainedWithoutIntermediateSymlinks,
  assertRealTaskFolderRoot
} from './task-folder-symlink'

async function removedByGit(member: TaskFolderMemberCheckout): Promise<boolean> {
  const { gitdirPath, checkoutPath, branch } = member
  if (
    !gitdirPath ||
    !branch ||
    member.gitMarkerIdentityOrigin !== 'creation' ||
    !isProbeableLocalPath(member.sourcePath)
  ) {
    return false
  }
  // Git records the resolved source even when the workspace stores a symlink.
  const sourcePath = await realpath(member.sourcePath)
  const gitDir = path.join(sourcePath, '.git')
  if (
    !isProbeableLocalPath(sourcePath) ||
    path.dirname(path.normalize(gitdirPath)) !== path.join(gitDir, 'worktrees')
  ) {
    return false
  }
  // A moved checkout or a stale registration can still hold work. Never prune either.
  return (
    (await isPathMissing(gitdirPath)) &&
    path.normalize(await runTaskFolderGit(sourcePath, ['rev-parse', '--absolute-git-dir'])) ===
      gitDir &&
    !(await findRegisteredWorktreeAtPath(sourcePath, checkoutPath, {
      includeCreatePreparations: true
    })) &&
    !(await runTaskFolderGit(sourcePath, ['branch', '--list', '--', branch]))
  )
}

/** Proves a missing checkout has no remaining registration or its source was deleted.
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
    !(await isDeletedFromExistingFolder(member.checkoutPath))
  ) {
    return false
  }
  const root = await assertRealTaskFolderRoot(taskFolderRoot).catch(() => null)
  return (
    root !== null &&
    (await assertPathContainedWithoutIntermediateSymlinks(root, member.checkoutPath)) &&
    ((await isDeletedFromExistingFolder(member.sourcePath)) ||
      (await removedByGit(member).catch(() => false)))
  )
}
