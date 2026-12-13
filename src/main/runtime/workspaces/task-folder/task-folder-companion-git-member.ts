import fs from 'node:fs/promises'
import path from 'node:path'
import type { TaskFolderMemberCheckout } from '../../../../shared/project/task-folder/task-folder-types'
import { copyCompanionIncludedFiles } from './task-folder-include-copy'
import {
  assertSafeGitArg,
  resolveTaskFolderMemberBaseRef,
  runTaskFolderGit,
  taskFolderBranchExists
} from './task-folder-git'
import type { ResolvedWorktreeMember } from './project-worktree-companion-members'

/** Adds one Git companion's worktree; `onWorktreeAdded` registers rollback before later steps can fail. */
export async function materializeCompanionGitMember(args: {
  companion: ResolvedWorktreeMember
  checkoutPath: string
  relativePath: string
  branchName: string
  requestedBaseBranch?: string
  memberBaseBranches?: Record<string, string>
  onWorktreeAdded: (item: {
    kind: 'git'
    sourcePath: string
    checkoutPath: string
    createdBranch?: string
  }) => void
}): Promise<TaskFolderMemberCheckout> {
  const { companion, checkoutPath, relativePath, branchName } = args
  const safeBranchName = assertSafeGitArg(branchName, 'branch')
  const existingBranch = await taskFolderBranchExists(companion.sourcePath, safeBranchName)
  const resolvedBase = existingBranch
    ? undefined
    : await resolveTaskFolderMemberBaseRef({
        repoPath: companion.sourcePath,
        memberDisplayName: companion.displayName,
        memberOverrideBase: args.memberBaseBranches?.[companion.memberId],
        ...(args.requestedBaseBranch ? { requestedBaseBranch: args.requestedBaseBranch } : {}),
        memberDefaultBase: companion.defaultBaseBranch,
        memberDefaultRemote: companion.defaultRemote
      })
  const addArgs = existingBranch
    ? ['worktree', 'add', '--end-of-options', checkoutPath, safeBranchName]
    : resolvedBase
      ? ['worktree', 'add', '-b', safeBranchName, '--end-of-options', checkoutPath, resolvedBase]
      : ['worktree', 'add', '-b', safeBranchName, '--end-of-options', checkoutPath]
  await runTaskFolderGit(companion.sourcePath, addArgs)
  args.onWorktreeAdded({
    kind: 'git',
    sourcePath: companion.sourcePath,
    checkoutPath,
    ...(!existingBranch ? { createdBranch: safeBranchName } : {})
  })

  await copyCompanionIncludedFiles(companion.sourcePath, checkoutPath)

  const rawGitDir = (
    await runTaskFolderGit(checkoutPath, ['rev-parse', '--git-dir']).catch(() => '')
  ).trim()
  const gitdirPath = rawGitDir ? path.resolve(checkoutPath, rawGitDir) : undefined
  const markerStat = await fs.lstat(path.join(checkoutPath, '.git')).catch(() => null)
  const gitMarkerInode = markerStat ? `${markerStat.dev}:${markerStat.ino}` : undefined

  return {
    memberId: companion.memberId,
    displayName: companion.displayName,
    kind: 'git',
    sourcePath: companion.sourcePath,
    checkoutPath,
    relativePath,
    ...(companion.repoId ? { repoId: companion.repoId } : {}),
    branch: branchName,
    ...(gitdirPath ? { gitdirPath } : {}),
    ...(gitMarkerInode ? { gitMarkerInode, gitMarkerIdentityOrigin: 'creation' as const } : {}),
    branchCreatedByOrca: !existingBranch
  }
}
