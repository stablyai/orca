import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import type {
  TaskFolderMemberCheckout,
  TaskFolderRecord
} from '../../../../shared/project/task-folder/task-folder-types'
import {
  copyCompanionIncludedFiles,
  copyWorktreeIncludedFiles,
  readWorktreeIncludeFromOrcaYaml
} from './task-folder-include-copy'
import {
  assertSafeGitArg,
  resolveTaskFolderMemberBaseRef,
  rollbackTaskFolderItems,
  runTaskFolderGit,
  taskFolderBranchExists,
  type TaskFolderRollbackItem
} from './task-folder-git'
import { trackSameNameRemoteBase } from '../../../git/worktrees/creation/worktree-add'
import { materializeTaskFolderReference } from './task-folder-reference'
import type { ProjectMultiMemberWorktreePlan } from './project-worktree-member-plan'

export type {
  ProjectMultiMemberWorktreePlan,
  ResolvedWorktreeMember
} from './project-worktree-member-plan'
export { resolveProjectPrimaryMembersForWorktree } from './project-worktree-member-plan'

export async function materializeCompanionMembersForWorktree(args: {
  plan: ProjectMultiMemberWorktreePlan
  taskRootPath: string
  anchorCheckoutPath: string
  branchName: string
  memberBaseBranches?: Record<string, string>
}): Promise<{
  taskFolderId: string
  taskFolderRoot: string
  members: TaskFolderMemberCheckout[]
}> {
  const { plan, taskRootPath, anchorCheckoutPath, branchName, memberBaseBranches } = args
  const taskFolderId = crypto.randomUUID()
  const members: TaskFolderMemberCheckout[] = [
    {
      memberId: plan.anchor.memberId,
      displayName: plan.anchor.displayName,
      kind: plan.anchor.kind,
      sourcePath: plan.anchor.sourcePath,
      checkoutPath: anchorCheckoutPath,
      relativePath: plan.anchor.segment,
      ...(plan.anchor.repoId ? { repoId: plan.anchor.repoId } : {}),
      branch: branchName
    }
  ]
  const extraRoots: string[] = []
  const rollbacks: TaskFolderRollbackItem[] = []

  try {
    // Also copy anchor repo's orca.yaml worktree.include files if configured.
    const anchorInclude = await readWorktreeIncludeFromOrcaYaml(plan.anchor.sourcePath)
    await copyWorktreeIncludedFiles(plan.anchor.sourcePath, anchorCheckoutPath, anchorInclude)

    for (const companion of plan.companions) {
      if (companion.mode === 'exclude') {
        continue
      }
      const checkoutPath = path.join(taskRootPath, companion.segment)
      await fs.mkdir(path.dirname(checkoutPath), { recursive: true })

      if (companion.mode === 'reference') {
        members.push(
          await materializeTaskFolderReference(
            companion,
            checkoutPath,
            companion.segment,
            memberBaseBranches?.[companion.memberId]
          )
        )
        rollbacks.push({ kind: 'reference', sourcePath: companion.sourcePath, checkoutPath })
        continue
      }

      if (companion.kind === 'folder') {
        const linked = await fs
          .symlink(
            companion.sourcePath,
            checkoutPath,
            process.platform === 'win32' ? 'junction' : 'dir'
          )
          .then(() => true)
          .catch(() => false)
        if (linked) {
          rollbacks.push({ kind: 'folder', sourcePath: companion.sourcePath, checkoutPath })
        }
        members.push({
          memberId: companion.memberId,
          displayName: companion.displayName,
          kind: 'folder',
          sourcePath: companion.sourcePath,
          checkoutPath: linked ? checkoutPath : companion.sourcePath,
          relativePath: companion.segment
        })
        extraRoots.push(companion.sourcePath)
        continue
      }

      const safeBranchName = assertSafeGitArg(branchName, 'branch')
      const existingBranch = await taskFolderBranchExists(companion.sourcePath, safeBranchName)
      const resolvedBase = existingBranch
        ? undefined
        : await resolveTaskFolderMemberBaseRef({
            repoPath: companion.sourcePath,
            memberDisplayName: companion.displayName,
            memberOverrideBase: memberBaseBranches?.[companion.memberId],
            memberDefaultBase: companion.defaultBaseBranch,
            memberDefaultRemote: companion.defaultRemote
          })
      // Like the anchor, inherit no upstream except a same-name remote base (tracked below).
      const newBranchArgs = ['--no-track', '-b', safeBranchName, '--end-of-options', checkoutPath]
      const addArgs = existingBranch
        ? ['worktree', 'add', '--end-of-options', checkoutPath, safeBranchName]
        : ['worktree', 'add', ...newBranchArgs, ...(resolvedBase ? [resolvedBase] : [])]
      await runTaskFolderGit(companion.sourcePath, addArgs)
      rollbacks.push({
        kind: 'git',
        sourcePath: companion.sourcePath,
        checkoutPath,
        ...(!existingBranch ? { createdBranch: branchName } : {})
      })
      if (resolvedBase) {
        const wslDistro = parseWslUncPath(checkoutPath)?.distro
        await trackSameNameRemoteBase(
          checkoutPath,
          safeBranchName,
          resolvedBase,
          `refs/remotes/${resolvedBase}`,
          wslDistro ? { wslDistro } : {}
        )
      }

      await copyCompanionIncludedFiles(companion.sourcePath, checkoutPath)

      const rawGitDir = (
        await runTaskFolderGit(checkoutPath, ['rev-parse', '--git-dir']).catch(() => '')
      ).trim()
      const gitdirPath = rawGitDir ? path.resolve(checkoutPath, rawGitDir) : undefined
      const markerStat = await fs.lstat(path.join(checkoutPath, '.git')).catch(() => null)
      const gitMarkerInode = markerStat ? `${markerStat.dev}:${markerStat.ino}` : undefined

      members.push({
        memberId: companion.memberId,
        displayName: companion.displayName,
        kind: 'git',
        sourcePath: companion.sourcePath,
        checkoutPath,
        relativePath: companion.segment,
        ...(companion.repoId ? { repoId: companion.repoId } : {}),
        branch: branchName,
        ...(gitdirPath ? { gitdirPath } : {}),
        ...(gitMarkerInode ? { gitMarkerInode, gitMarkerIdentityOrigin: 'creation' as const } : {}),
        branchCreatedByOrca: !existingBranch
      })
    }

    const now = Date.now()
    const record: TaskFolderRecord = {
      id: taskFolderId,
      projectId: plan.projectId,
      taskRootPath,
      branchName,
      members,
      extraRoots,
      createdAt: now,
      updatedAt: now
    }
    await fs.writeFile(
      path.join(taskRootPath, '.orca-task-folder.json'),
      JSON.stringify(record, null, 2),
      'utf8'
    )
    return { taskFolderId, taskFolderRoot: taskRootPath, members }
  } catch (error) {
    await rollbackTaskFolderItems(rollbacks, taskRootPath)
    throw error
  }
}

export {
  assertCompanionMembersCleanForRemoval,
  assertStoredWorktreeCompanionsClean,
  cleanupCompanionMembersForWorktree,
  cleanupStoredWorktreeCompanions
} from './project-worktree-companion-cleanup'
