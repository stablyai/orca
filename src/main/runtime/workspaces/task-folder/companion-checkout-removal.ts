import { realpath } from 'node:fs/promises'
import { resolveGitCommonDirectory } from '#shared/git/metadata/git-common-directory'
import { parseWslUncPath, toLinuxPath } from '#shared/file-access/wsl-paths'
import { isSubmoduleWorktreeRemovalRefusal } from '#shared/worktree/removal/removal'
import { readGitCommandFailureText } from '#shared/git/commands/git-command-failure-text'
import type { TaskFolderMemberCheckout } from '#shared/project/task-folder/task-folder-types'
import { rethrowWslBridgeOfflineRefusal } from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import {
  preserveDetachedHeadBeforeWorktreeRemoval,
  readDetachedHeadBeforeRemoval
} from '../../../git/worktrees/removal/detached-worktree-head-preservation'
import {
  UNFORCED_WORKTREE_REMOVE_ARGS,
  recheckSubmoduleCheckoutBeforeForce
} from '../../../git/worktrees/removal/worktree-removal-preflight'
import { readRepoCommonDirFromGit } from '../../../git/worktrees/catalog/worktree-list-reader'
import { isQuietGitControlFlowExit } from '../../../git/command-runner/host-routing/git-command-resolution'
import { localGitRuntimeDistro } from '../../../git/command-runner/host-routing/local-git-runtime-route'
import { areWorktreePathsEqual } from '../../../git/worktrees/catalog/worktree-path-comparison'
import {
  guardWslUncPathAccess,
  wslStopTripwireForPath
} from '../../../wsl/filesystem/wsl-unc-access-gate'
import { resolveWslGuestRealDirAsync } from '../../../wsl/filesystem/unc-path-access'
import { runTaskFolderGit } from './task-folder-git'

/** Saves detached commits before removing, so a refused save keeps the checkout for a retry. */
export async function removeCompanionCheckout(
  { sourcePath, checkoutPath }: TaskFolderMemberCheckout,
  checkedOutBranch: string | null,
  {
    force,
    keepCompanionChanges,
    beforeCompanionDelete
  }: {
    force?: boolean
    keepCompanionChanges?: boolean
    beforeCompanionDelete?: (path: string) => Promise<void>
  }
): Promise<void> {
  if (!checkedOutBranch) {
    await saveDetachedCommits(sourcePath, checkoutPath, force)
  }
  const remove = async (args: readonly string[]) => {
    await beforeCompanionDelete?.(checkoutPath)
    return runTaskFolderGit(sourcePath, [...args, '--', checkoutPath])
  }
  const forceArgs = ['worktree', 'remove', '--force']
  if (force && !keepCompanionChanges) {
    await remove(forceArgs)
    return
  }
  try {
    await remove(UNFORCED_WORKTREE_REMOVE_ARGS)
  } catch (error) {
    // Git refuses every checkout holding submodules; force only after rechecking nothing would be lost.
    const wslDistro = parseWslUncPath(checkoutPath)?.distro
    if (
      !keepCompanionChanges ||
      !isSubmoduleWorktreeRemovalRefusal(readGitCommandFailureText(error)) ||
      !(await recheckSubmoduleCheckoutBeforeForce(checkoutPath, wslDistro ? { wslDistro } : {}))
    ) {
      throw error
    }
    await remove(forceArgs)
  }
}

async function saveDetachedCommits(
  sourcePath: string,
  checkoutPath: string,
  force?: boolean
): Promise<void> {
  const args = ['rev-parse', '--verify', ...(force ? ['--quiet'] : []), 'HEAD^{commit}']
  const readHead = () =>
    runTaskFolderGit(checkoutPath, args).catch((error: unknown) => {
      rethrowWslBridgeOfflineRefusal(error)
      // Only --verify --quiet's missing revision may be discarded on a forced cleanup.
      if (force && isQuietGitControlFlowExit(error)) {
        return ''
      }
      throw error
    })
  const head = await readHead()
  const wslDistro = parseWslUncPath(sourcePath)?.distro ?? localGitRuntimeDistro(sourcePath)
  const gitOptions = wslDistro ? { wslDistro } : {}
  function verifyHead(current: string) {
    if (current !== head) {
      throw new Error('Companion HEAD changed while saving commits')
    }
  }
  if (head) {
    // Source members may name a subdirectory. Only Git can resolve it reliably.
    const [source, checkout] = await Promise.all([
      readRepoCommonDirFromGit(sourcePath, gitOptions),
      wslDistro
        ? readRepoCommonDirFromGit(checkoutPath, gitOptions)
        : guardWslUncPathAccess(checkoutPath, () =>
            resolveGitCommonDirectory(checkoutPath, {
              beforeTouch: wslStopTripwireForPath(checkoutPath)
            })
          )
    ])
    const canonical = (path: string) =>
      guardWslUncPathAccess(
        path,
        () =>
          wslDistro ? resolveWslGuestRealDirAsync(wslDistro, toLinuxPath(path)) : realpath(path),
        gitOptions
      )
    async function sameRepository(a: string, b: string) {
      if (areWorktreePathsEqual(a, b)) {
        return true
      }
      const [left, right] = await Promise.all([canonical(a), canonical(b)])
      return left && right && areWorktreePathsEqual(left, right)
    }
    if (!source || !checkout || !(await sameRepository(source, checkout))) {
      throw new Error(
        `Cannot verify that the companion repository at ${sourcePath} owns ${checkoutPath}. Check access and the Git link before retrying.`
      )
    }
    const detached = await readDetachedHeadBeforeRemoval(checkoutPath, head, gitOptions)
    verifyHead(detached.head)
    await preserveDetachedHeadBeforeWorktreeRemoval(sourcePath, checkoutPath, detached, gitOptions)
  }
  // Git cannot compare and remove atomically. Check again after saving the branch.
  verifyHead(await readHead())
}
