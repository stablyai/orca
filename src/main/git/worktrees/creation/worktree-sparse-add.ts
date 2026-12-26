import { unconfirmedCheckoutAtPathError } from '#shared/worktree/removal/removal'
import { readCheckoutMarkerIdentity } from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import { checkoutWorkersGitArgs } from './checkout-workers-git-args'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { retryOnGitLockContention } from '../../../../shared/git/commands/git-lock-contention'
import { gitConfigWrite } from './worktree-config-write'
import { addWorktreeDeferringLocalBaseUpdate } from './worktree-add'
import { trackReusedBranchRemoteBase } from './worktree-add-base-config'
import { runWithGitReadCacheInvalidation } from '../../source-control/git-read-cache-invalidation'
import type {
  AddWorktreeOptions,
  AddWorktreeResult,
  GitWorktreeExecOptions,
  SparseWorktreeCreateError
} from '../worktree-operation-options'
import { gitExecOptions } from '../worktree-operation-options'
import { removeWorktree } from '../removal/worktree-removal'
import { invalidateSparseCheckoutState } from '../sparse-checkout/worktree-sparse-checkout-cache'

export async function addSparseWorktree(
  repoPath: string,
  worktreePath: string,
  branch: string,
  directories: string[],
  baseBranch?: string,
  refreshLocalBaseRef = false,
  options: AddWorktreeOptions = {}
): Promise<AddWorktreeResult> {
  let rollback: 'force' | 'clean' | null = null
  let expectedMarker: string | undefined
  let verifyCheckout: (() => Promise<void>) | undefined
  let addResult: AddWorktreeResult = {}
  try {
    const added = await addWorktreeDeferringLocalBaseUpdate(
      repoPath,
      worktreePath,
      branch,
      baseBranch,
      refreshLocalBaseRef,
      true,
      options
    )
    addResult = added.result
    // A checkout hook can replace the registration without replacing the reserved directory.
    const verifyRoot = options.verifyCheckoutRoot
    if (verifyRoot) {
      expectedMarker = await readCheckoutMarkerIdentity(worktreePath, options)
      if (!expectedMarker) {
        throw unconfirmedCheckoutAtPathError(worktreePath)
      }
      await verifyRoot()
      verifyCheckout = async () => {
        await verifyRoot()
        if ((await readCheckoutMarkerIdentity(worktreePath, options)) !== expectedMarker) {
          throw unconfirmedCheckoutAtPathError(worktreePath)
        }
      }
    }
    rollback = verifyCheckout ? 'clean' : 'force'
    const [checkoutWorkersArgs] = await Promise.all([
      checkoutWorkersGitArgs(worktreePath, options),
      // Why: init is a multi-step config migration that skips itself once begun, so it is never retried.
      gitExecFileAsync(['sparse-checkout', 'init', '--cone'], gitExecOptions(worktreePath, options))
    ])
    await retryOnGitLockContention(() =>
      gitExecFileAsync(['sparse-checkout', 'set', '--', ...directories], {
        ...gitExecOptions(worktreePath, options),
        admissionClass: 'checkout'
      })
    )
    invalidateSparseCheckoutState(repoPath, worktreePath)
    await gitExecFileAsync([...checkoutWorkersArgs, 'checkout', branch], {
      ...gitExecOptions(worktreePath, options),
      admissionClass: 'checkout'
    })
    if (verifyCheckout) {
      // Checkout and its hook succeeded. A failed verification must leave their files in place.
      rollback = null
      await verifyCheckout()
    }
    if (options.checkoutExistingBranch) {
      await runWithGitReadCacheInvalidation(() =>
        trackReusedBranchRemoteBase(worktreePath, branch, options)
      )
    }
    added.updateCheckedOutLocalBase?.()
    return addResult
  } catch (error) {
    const wrapped: SparseWorktreeCreateError =
      error instanceof Error ? (error as SparseWorktreeCreateError) : new Error(String(error))
    if (rollback) {
      if (!options.checkoutExistingBranch) {
        try {
          await unsetWorktreeCreationBase(worktreePath, branch, options)
        } catch (cleanupError) {
          console.warn(
            `addSparseWorktree: failed to clear creation base for ${worktreePath}`,
            cleanupError
          )
        }
      }
      try {
        await removeWorktree(repoPath, worktreePath, rollback === 'force', {
          deleteBranch: !options.checkoutExistingBranch,
          beforeCheckoutDelete: verifyCheckout,
          expectedMarker,
          // Roll back only the new branch, which has no user commits.
          forceBranchDelete: !options.checkoutExistingBranch,
          ...(options.wslDistro ? { wslDistro: options.wslDistro } : {})
        })
      } catch {
        wrapped.cleanupFailed = true
        wrapped.message = `${wrapped.message} (cleanup also failed — the partially created worktree at "${worktreePath}" may need manual removal)`
      }
    }
    throw wrapped
  }
}

async function unsetWorktreeCreationBase(
  worktreePath: string,
  branch: string,
  options: GitWorktreeExecOptions = {}
): Promise<void> {
  try {
    await gitConfigWrite(
      ['config', '--local', '--unset-all', `branch.${branch}.base`],
      worktreePath,
      options
    )
  } catch {}
}
