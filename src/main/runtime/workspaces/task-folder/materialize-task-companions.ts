import fs from 'node:fs/promises'
import path from 'node:path'
import { mapWithConcurrencyUntilFailure } from '../../../../shared/concurrency/map-with-concurrency'
import type { TaskFolderMemberCheckout } from '../../../../shared/project/task-folder/task-folder-types'
import type { ResolvedWorktreeMember } from './project-worktree-companion-members'
import { addTaskFolderGitMember, runTaskFolderGit } from './task-folder-git'
import { copyCompanionIncludedFiles } from './task-folder-include-copy'
import type { TaskFolderRollbackItem } from './task-folder-rollback'

const MEMBER_CONCURRENCY = 4

export async function materializeTaskCompanions(args: {
  companions: readonly ResolvedWorktreeMember[]
  relativePath: (companion: ResolvedWorktreeMember) => string
  taskRootPath: string
  branchName: string
  baseBranch?: string
  memberBaseBranches?: Record<string, string>
  refreshRemoteBase?: boolean
  rollbacks: TaskFolderRollbackItem[]
}): Promise<{ members: TaskFolderMemberCheckout[]; extraRoots: string[]; warnings: string[] }> {
  const { branchName, rollbacks } = args
  const members: TaskFolderMemberCheckout[] = []
  const extraRoots: string[] = []
  const jobs: { companion: ResolvedWorktreeMember; member: TaskFolderMemberCheckout }[] = []
  // Reserve paths and link folders in plan order, before starting concurrent Git hooks.
  for (const companion of args.companions) {
    const { memberId, displayName, kind, sourcePath, repoId } = companion
    const relativePath = args.relativePath(companion)
    const checkoutPath = path.join(args.taskRootPath, ...relativePath.split('/'))
    const parent = path.dirname(checkoutPath)
    if (await fs.mkdir(parent, { recursive: true })) {
      rollbacks.push({ kind: 'directory', checkoutPath: parent })
    }
    const member: TaskFolderMemberCheckout = {
      memberId,
      displayName,
      kind,
      sourcePath,
      checkoutPath,
      relativePath
    }
    members.push(member)
    if (kind === 'folder') {
      try {
        await fs.symlink(
          sourcePath,
          checkoutPath,
          process.platform === 'win32' ? 'junction' : 'dir'
        )
        const { dev, ino } = await fs.lstat(checkoutPath)
        rollbacks.push({ kind: 'folder', checkoutPath, sourcePath, dev, ino })
      } catch {
        member.checkoutPath = sourcePath
      }
      extraRoots.push(sourcePath)
    } else {
      if (repoId) {
        member.repoId = repoId
      }
      jobs.push({ companion, member })
    }
  }

  const warnings = await mapWithConcurrencyUntilFailure(
    jobs,
    MEMBER_CONCURRENCY,
    async ({ companion, member }) => {
      const { sourcePath, checkoutPath } = member
      const messages: string[] = []
      member.baseRef = await addTaskFolderGitMember({
        repoPath: sourcePath,
        memberDisplayName: companion.displayName,
        memberOverrideBase: args.memberBaseBranches?.[companion.memberId],
        memberDefaultBase: companion.defaultBaseBranch,
        memberDefaultRemote: companion.defaultRemote,
        refreshRemoteBase: args.refreshRemoteBase,
        requestedBaseBranch: args.baseBranch,
        onWarning: (warning) => messages.push(warning),
        checkoutPath,
        branchName,
        rollbacks
      })
      member.branch = branchName
      member.branchCreatedByOrca = true
      const gitDir = await runTaskFolderGit(checkoutPath, ['rev-parse', '--git-dir']).catch(
        () => ''
      )
      if (gitDir) {
        member.gitdirPath = path.resolve(checkoutPath, gitDir)
      }
      const marker = await fs.lstat(path.join(checkoutPath, '.git')).catch(() => null)
      if (marker) {
        member.gitMarkerInode = `${marker.dev}:${marker.ino}`
        member.gitMarkerIdentityOrigin = 'creation'
      }
      return messages
    }
  )

  // Do not dirty clean checkouts with include files until every add has succeeded.
  await mapWithConcurrencyUntilFailure(jobs, MEMBER_CONCURRENCY, ({ member }) =>
    copyCompanionIncludedFiles(member.sourcePath, member.checkoutPath)
  )
  return { members, extraRoots, warnings: warnings.flat() }
}
