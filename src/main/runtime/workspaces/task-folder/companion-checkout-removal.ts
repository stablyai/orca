import type { TaskFolderMemberCheckout } from '../../../../shared/project/task-folder/task-folder-types'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { readGitCommandFailureText } from '../../../../shared/git/commands/git-command-failure-text'
import {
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
  checkoutPath: string
): Promise<CompanionRemovalBlocker | null> {
  try {
    await assertWorktreeCleanForRemoval(checkoutPath, false, companionGitOptions(checkoutPath))
    return null
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    if (message === SUBMODULE_REMOVAL_REFUSAL) {
      return 'submodule-work'
    }
    return classifyWorktreeForceDeleteReason(message) ? 'dirty' : 'unreadable'
  }
}

export async function removeCompanionCheckout(
  { sourcePath, checkoutPath }: Pick<TaskFolderMemberCheckout, 'sourcePath' | 'checkoutPath'>,
  force: boolean
): Promise<void> {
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
      !isSubmoduleWorktreeRemovalRefusal(readGitCommandFailureText(error)) ||
      !(await recheckSubmoduleCheckoutBeforeForce(checkoutPath, companionGitOptions(checkoutPath)))
    ) {
      throw error
    }
    await runTaskFolderGit(sourcePath, forceArgs)
  }
}
