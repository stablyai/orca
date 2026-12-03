import { dirname } from 'node:path'
import { windowsLongPathGitArgs } from '../../../../shared/git/compatibility/windows-long-path-git-args'
import { GitCommandTimeoutError } from '../../../../shared/git/commands/git-command-timeout'
import { assertNoPendingWorktreeRemovalConflict } from '../../../workspaces/removal/worktree-removal-table'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { invalidateWslLinkedWorktreeGitRouting } from '../../command-runner/host-routing/wsl-linked-worktree-git-routing'
import { withRepoRefMaintenancePaused } from '../../refs/maintenance/local-repo-ref-maintenance'
import { runWithGitReadCacheInvalidation } from '../../source-control/git-read-cache-invalidation'
import { bumpWorktreeScanGeneration } from '../catalog/worktree-scan-cache'
import {
  gitExecOptions,
  resolveWorktreeAddTimeoutMs,
  worktreeAddTimeoutMessage,
  type AddWorktreeOptions,
  type AddWorktreeResult
} from '../worktree-operation-options'
import { checkoutWorkersGitArgs } from './checkout-workers-git-args'
import { supportsGitHookRun } from './git-hook-run-support'
import {
  configurePushAutoSetupRemote,
  persistWorktreeCreationBase,
  resolveWorktreeAddBaseContext,
  trackSameNameRemoteBase,
  type WorktreeAddBaseContext
} from './worktree-add-base-config'
import { createWorktreeCheckoutProgressReader } from './worktree-checkout-progress'
import { addWorktreeWithCowTemplate } from './worktree-cow-add'
import { getReadyCowTemplate } from './worktree-cow-template'

export {
  configurePushAutoSetupRemote,
  persistWorktreeCreationBase,
  resolveWorktreeAddBaseContext,
  trackSameNameRemoteBase,
  type WorktreeAddBaseContext
} from './worktree-add-base-config'

type AddWorktreeOutcome = { result: AddWorktreeResult; updateCheckedOutLocalBase?: () => void }

/** Create a worktree; new branches record base lineage and may enable repo-wide push.autoSetupRemote. */
export async function addWorktree(
  ...args: Parameters<typeof addWorktreeDeferringLocalBaseUpdate>
): Promise<AddWorktreeResult> {
  const { result, updateCheckedOutLocalBase } = await addWorktreeDeferringLocalBaseUpdate(...args)
  updateCheckedOutLocalBase?.()
  return result
}

/** For callers with checkout work left: they start the checked-out base update once it is done. */
export async function addWorktreeDeferringLocalBaseUpdate(
  repoPath: string,
  worktreePath: string,
  branch: string,
  baseBranch?: string,
  refreshLocalBaseRef = false,
  noCheckout = false,
  options: AddWorktreeOptions = {}
): Promise<AddWorktreeOutcome> {
  try {
    return await withRepoRefMaintenancePaused('worktree-add', () =>
      runWithGitReadCacheInvalidation(() =>
        performAddWorktree(
          repoPath,
          worktreePath,
          branch,
          baseBranch,
          refreshLocalBaseRef,
          noCheckout,
          options
        )
      )
    )
  } finally {
    bumpWorktreeScanGeneration(repoPath)
  }
}

async function performAddWorktree(
  repoPath: string,
  worktreePath: string,
  branch: string,
  baseBranch?: string,
  refreshLocalBaseRef = false,
  noCheckout = false,
  options: AddWorktreeOptions = {}
): Promise<AddWorktreeOutcome> {
  // Wait for background removal ownership to end before reusing its path or branch.
  assertNoPendingWorktreeRemovalConflict(repoPath, { worktreePath, branch })
  let baseContext: WorktreeAddBaseContext | undefined
  const args = [...windowsLongPathGitArgs(repoPath), 'worktree', 'add']
  let effectiveBase: string | undefined
  if (options.trackRemoteBranch && !baseBranch) {
    throw new Error('Reuse branch requires a remote-tracking ref when the local branch is missing.')
  }
  // Overlaps base resolution; never rejects.
  const checkoutWorkersArgs = noCheckout ? [] : checkoutWorkersGitArgs(repoPath, options)
  if (noCheckout) {
    args.push('--no-checkout')
  }
  if (options.checkoutExistingBranch) {
    args.push(worktreePath, branch)
  } else {
    // Avoid inheriting the base's upstream; same-name remote bases are tracked explicitly afterward.
    args.push('--no-track', '-b', branch, worktreePath)
    if (baseBranch) {
      baseContext = await resolveWorktreeAddBaseContext(
        repoPath,
        baseBranch,
        refreshLocalBaseRef,
        options,
        branch
      )
      effectiveBase = baseContext.effectiveBase
      if (options.trackRemoteBranch && !effectiveBase.startsWith('refs/remotes/')) {
        throw new Error(
          'Reuse branch requires a remote-tracking ref when the local branch is missing.'
        )
      }
      args.push(effectiveBase)
    }
  }
  // Read Git's existing stderr meter without requesting extra progress output.
  const checkoutProgress =
    options.onCheckoutProgress && !noCheckout
      ? createWorktreeCheckoutProgressReader(options.onCheckoutProgress)
      : null
  const workspaceRoot = dirname(worktreePath)
  const useCowTemplate =
    !noCheckout &&
    getReadyCowTemplate(repoPath, workspaceRoot) !== null &&
    (await supportsGitHookRun(repoPath, options))

  try {
    await (useCowTemplate
      ? addWorktreeWithCowTemplate({
          repoPath,
          workspaceRoot,
          worktreePath,
          branch,
          gitAddArgs: args,
          checkoutWorkersArgs,
          ...(checkoutProgress ? { onCheckoutStderr: checkoutProgress.read } : {}),
          options
        })
      : gitExecFileAsync([...(await checkoutWorkersArgs), ...args], {
          ...gitExecOptions(repoPath, options),
          ...(!noCheckout ? { admissionClass: 'checkout' as const } : {}),
          // Resolve per call so later environment overrides take effect.
          timeout: resolveWorktreeAddTimeoutMs(),
          ...(checkoutProgress ? { onStderr: checkoutProgress.read } : {})
        }))
  } catch (error) {
    // Settle the refresh and advisory suggestion before leaving the caller's maintenance pause on failure.
    await Promise.all([
      baseContext?.pendingLocalBaseRefRefresh,
      baseContext?.pendingLocalBaseRefUpdateSuggestion
    ])
    if (error instanceof GitCommandTimeoutError) {
      error.message = worktreeAddTimeoutMessage(error.timeoutMs)
    }
    throw error
  } finally {
    checkoutProgress?.close()
    // Even late failures can rewrite .git; invalidate pre-create routing before follow-up commands.
    invalidateWslLinkedWorktreeGitRouting(worktreePath)
  }

  if (options.checkoutExistingBranch) {
    return { result: {} }
  }

  let upstreamWarning: string | undefined
  if (effectiveBase && baseBranch) {
    await persistWorktreeCreationBase(worktreePath, branch, effectiveBase, options)
    const tracked = await trackSameNameRemoteBase(
      worktreePath,
      branch,
      baseBranch,
      effectiveBase,
      options
    )
    if (options.trackRemoteBranch && !tracked) {
      upstreamWarning = `Could not set ${effectiveBase} as the upstream of "${branch}". Check the push destination before pushing; Git may use a different remote.`
    }
  }

  // Git >= 2.37 can set an upstream on first push; --local intentionally writes shared repo config.
  await configurePushAutoSetupRemote(worktreePath, options)
  const [localBaseRefRefresh, localBaseRefUpdateSuggestion] = await Promise.all([
    baseContext?.pendingLocalBaseRefRefresh,
    baseContext?.pendingLocalBaseRefUpdateSuggestion
  ])
  return {
    result: {
      ...(localBaseRefRefresh ? { localBaseRefRefresh } : {}),
      ...(upstreamWarning ? { upstreamWarning } : {}),
      ...(localBaseRefUpdateSuggestion ? { localBaseRefUpdateSuggestion } : {})
    },
    updateCheckedOutLocalBase: baseContext?.updateCheckedOutLocalBase
  }
}
