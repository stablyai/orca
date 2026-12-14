import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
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
  addTaskFolderGitMember,
  rollbackTaskFolderItems,
  runTaskFolderGit,
  type TaskFolderRollbackItem
} from './task-folder-git'
import { linkNestedCompanion } from './link-nested-companion'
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
  refreshRemoteBase?: boolean
}): Promise<{
  taskFolderId: string
  staleBaseWarning?: string
  taskFolderRoot: string
  members: TaskFolderMemberCheckout[]
}> {
  const { plan, taskRootPath, anchorCheckoutPath, branchName, memberBaseBranches } = args
  const warnings: string[] = []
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

      await addTaskFolderGitMember({
        repoPath: companion.sourcePath,
        memberDisplayName: companion.displayName,
        memberOverrideBase: memberBaseBranches?.[companion.memberId],
        memberDefaultBase: companion.defaultBaseBranch,
        memberDefaultRemote: companion.defaultRemote,
        refreshRemoteBase: args.refreshRemoteBase,
        onWarning: (warning) => warnings.push(warning),
        checkoutPath,
        branchName
      })
      rollbacks.push({
        kind: 'git',
        sourcePath: companion.sourcePath,
        checkoutPath,
        createdBranch: branchName
      })

      await copyCompanionIncludedFiles(companion.sourcePath, checkoutPath)
      await linkNestedCompanion(
        plan.anchor.sourcePath,
        anchorCheckoutPath,
        companion.sourcePath,
        checkoutPath
      )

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
        branchCreatedByOrca: true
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
    return {
      ...(warnings.length ? { staleBaseWarning: warnings.join(' ') } : {}),
      taskFolderId,
      taskFolderRoot: taskRootPath,
      members
    }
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
