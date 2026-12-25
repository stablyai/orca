import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import type { TaskFolderMemberCheckout } from '../../../../shared/project/task-folder/task-folder-types'
import { rethrowWslBridgeOfflineRefusal } from '../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import {
  preserveDetachedHeadBeforeWorktreeRemoval,
  readDetachedHeadBeforeRemoval
} from '../../../git/worktrees/removal/detached-worktree-head-preservation'
import { runTaskFolderGit } from './task-folder-git'

/** Saves detached commits before removing, so a refused save keeps the checkout for a retry. */
export async function removeCompanionCheckout(
  { sourcePath, checkoutPath }: TaskFolderMemberCheckout,
  checkedOutBranch: string | null,
  { force }: { force?: boolean }
): Promise<void> {
  if (!checkedOutBranch) {
    await saveDetachedCommits(sourcePath, checkoutPath, force)
  }
  const forceArgs = force ? ['--force'] : []
  await runTaskFolderGit(sourcePath, ['worktree', 'remove', ...forceArgs, '--', checkoutPath])
}

async function saveDetachedCommits(
  sourcePath: string,
  checkoutPath: string,
  force?: boolean
): Promise<void> {
  const head = await runTaskFolderGit(checkoutPath, [
    'rev-parse',
    '--verify',
    'HEAD^{commit}'
  ]).catch((error: unknown) => {
    rethrowWslBridgeOfflineRefusal(error)
    if (!force) {
      throw error
    }
    // An unreadable HEAD names no commit to save and must not block a forced delete.
    return ''
  })
  if (!head) {
    return
  }
  const wslDistro = parseWslUncPath(sourcePath)?.distro
  const gitOptions = wslDistro ? { wslDistro } : {}
  const detached = await readDetachedHeadBeforeRemoval(checkoutPath, head, gitOptions)
  await preserveDetachedHeadBeforeWorktreeRemoval(sourcePath, checkoutPath, detached, gitOptions)
}
