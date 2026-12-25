import { dirname } from 'node:path'
import { GitCommandTimeoutError } from '../../../../shared/git/commands/git-command-timeout'
import { assertNoPendingWorktreeRemovalConflict } from '../../../workspaces/removal/worktree-removal-table'
import { invalidateWslLinkedWorktreeGitRouting } from '../../command-runner/host-routing/wsl-linked-worktree-git-routing'
import { withRepoRefMaintenancePaused } from '../../refs/maintenance/local-repo-ref-maintenance'
import { runWithGitReadCacheInvalidation } from '../../source-control/git-read-cache-invalidation'
import { bumpWorktreeScanGeneration } from '../catalog/worktree-scan-cache'
import {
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
import { runWorktreeAddWithMissingRegistrationRecovery } from './worktree-add-missing-registration'
import { formatWorktreeStartPoint } from './worktree-base-ref-probe'
import { createWorktreeCheckoutProgressReader } from './worktree-checkout-progress'
import { addWorktreeWithCowTemplate } from './worktree-cow-add'
import { getReadyCowTemplate } from './worktree-cow-template'
import { supportsJjWorkspaces } from '../jj/jj-command'
import { addJjWorkspace } from '../jj/jj-workspace-add'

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
  ...args: Parameters<typeof performAddWorktree>
): Promise<AddWorktreeOutcome> {
  try {
    return await withRepoRefMaintenancePaused('worktree-add', () =>
      runWithGitReadCacheInvalidation(() => performAddWorktree(...args))
    )
  } finally {
    bumpWorktreeScanGeneration(args[0])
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
  let startPoint: string | undefined
  const args = ['worktree', 'add']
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
      startPoint = formatWorktreeStartPoint(effectiveBase, baseContext.effectiveBaseOid)
      args.push(startPoint)
    }
  }
  // Read Git's existing stderr meter without requesting extra progress output.
  const checkoutProgress =
    options.onCheckoutProgress && !noCheckout
      ? createWorktreeCheckoutProgressReader(options.onCheckoutProgress)
      : null
  const workspaceRoot = dirname(worktreePath)
  // Sparse checkouts stay on Git: jj ignores Git's sparse rules and would record the rest as deleted.
  const useJjWorkspace = !noCheckout && (await supportsJjWorkspaces(repoPath, options))
  const useCowTemplate =
    !noCheckout &&
    !useJjWorkspace &&
    getReadyCowTemplate(repoPath, workspaceRoot) !== null &&
    (await supportsGitHookRun(repoPath, options))

  try {
    await (useJjWorkspace
      ? addJjWorkspace({
          repoPath,
          worktreePath,
          branch,
          startPoint,
          checkoutWorkersArgs,
          options,
          ...(checkoutProgress ? { onStderr: checkoutProgress.read } : {})
        })
      : useCowTemplate
        ? addWorktreeWithCowTemplate({
            repoPath,
            workspaceRoot,
            worktreePath,
            branch,
            base: baseContext ? { ...baseContext, startPoint } : undefined,
            gitAddArgs: args,
            checkoutWorkersArgs,
            ...(checkoutProgress ? { onCheckoutStderr: checkoutProgress.read } : {}),
            options
          })
        : runWorktreeAddWithMissingRegistrationRecovery({
            repoPath,
            worktreePath,
            branch,
            base: baseContext ? { ...baseContext, startPoint } : undefined,
            addArgs: args,
            checkoutWorkersArgs,
            noCheckout,
            options,
            onStderr: checkoutProgress?.read
          }))
  } catch (error) {
    // Settle the refresh before leaving the caller's maintenance pause on failure.
    await baseContext?.pendingLocalBaseRefRefresh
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
  const localBaseRefRefresh = await baseContext?.pendingLocalBaseRefRefresh
  const { localBaseRefUpdateSuggestion } = baseContext ?? {}
  return {
    result: {
      ...(localBaseRefRefresh ? { localBaseRefRefresh } : {}),
      ...(upstreamWarning ? { upstreamWarning } : {}),
      ...(localBaseRefUpdateSuggestion ? { localBaseRefUpdateSuggestion } : {})
    },
    updateCheckedOutLocalBase: baseContext?.updateCheckedOutLocalBase
  }
}
