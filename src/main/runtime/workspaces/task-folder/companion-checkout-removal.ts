import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import type { TaskFolderMemberCheckout } from '../../../../shared/project/task-folder/task-folder-types'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { readGitCommandFailureStderr } from '../../../../shared/git/commands/git-command-failure-text'
import {
  SUBMODULE_DIRTY_REMOVAL_DETAIL,
  SUBMODULE_REMOVAL_REFUSAL,
  classifyWorktreeForceDeleteReason,
  isSubmoduleWorktreeRemovalRefusal
} from '../../../../shared/worktree/removal/removal'
import {
  assertWorktreeCleanForRemoval,
  recheckSubmoduleCheckoutBeforeForce
} from '../../../git/worktrees/removal/worktree-removal-preflight'
import { runTaskFolderGit } from './task-folder-git'

type CompanionRemovalBlocker = 'dirty' | 'submodule-work' | 'unreadable'

function companionGitOptions(memberPath: string): { wslDistro?: string } {
  const wslDistro = parseWslUncPath(memberPath)?.distro
  return wslDistro ? { wslDistro } : {}
}

/** Why a companion checkout must not be removed without force, by the rules of ordinary workspaces. */
export async function readCompanionRemovalBlocker(
  member: TaskFolderMemberCheckout
): Promise<CompanionRemovalBlocker | null> {
  try {
    await assertCompanionMarker(member)
    await assertWorktreeCleanForRemoval(
      member.checkoutPath,
      false,
      companionGitOptions(member.checkoutPath)
    )
    return null
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    if (
      message === SUBMODULE_REMOVAL_REFUSAL ||
      message.startsWith(SUBMODULE_DIRTY_REMOVAL_DETAIL)
    ) {
      return 'submodule-work'
    }
    return classifyWorktreeForceDeleteReason(message) ? 'dirty' : 'unreadable'
  }
}

export async function assertCompanionMarker(member: TaskFolderMemberCheckout): Promise<void> {
  const marker = await lstat(join(member.checkoutPath, '.git'))
  if (
    !marker.isFile() ||
    member.gitMarkerIdentityOrigin !== 'creation' ||
    member.gitMarkerInode !== `${marker.dev}:${marker.ino}`
  ) {
    throw new Error(`Cannot verify the original checkout for companion "${member.displayName}"`)
  }
}

export async function removeCompanionCheckout(
  member: TaskFolderMemberCheckout,
  force: boolean
): Promise<void> {
  const { sourcePath, checkoutPath } = member
  const forceArgs = ['worktree', 'remove', '--force', '--', checkoutPath]
  try {
    await runTaskFolderGit(
      sourcePath,
      force ? forceArgs : ['worktree', 'remove', '--', checkoutPath]
    )
  } catch (error) {
    // Git refuses every checkout holding submodules; force only after rechecking nothing would be lost.
    if (
      force ||
      !isSubmoduleWorktreeRemovalRefusal(readGitCommandFailureStderr(error) ?? '') ||
      !(await recheckSubmoduleCheckoutBeforeForce(checkoutPath, companionGitOptions(checkoutPath)))
    ) {
      throw error
    }
    // The submodule scan can outlive the checkout it inspected.
    await assertCompanionMarker(member)
    await runTaskFolderGit(sourcePath, forceArgs)
  }
}
