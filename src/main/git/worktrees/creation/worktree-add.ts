import { GitCommandTimeoutError } from '../../../../shared/git/commands/git-command-timeout'
import type { LocalBaseRefRefreshResult } from '../../../../shared/worktree/base-refs/base-ref-drift-types'
import { checkoutWorkersGitArgs } from './checkout-workers-git-args'
import { withRepoRefMaintenancePaused } from '../../refs/maintenance/local-repo-ref-maintenance'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { gitConfigWrite } from './worktree-config-write'
import { runWithGitReadCacheInvalidation } from '../../source-control/git-read-cache-invalidation'
import { invalidateWslLinkedWorktreeGitRouting } from '../../command-runner/host-routing/wsl-linked-worktree-git-routing'
import { parseRemoteTrackingLocalBaseRef } from './remote-tracking-local-base-ref'
import { formatWorktreeStartPoint, resolveEffectiveWorktreeBase } from './worktree-base-ref-probe'
import type {
  AddWorktreeOptions,
  AddWorktreeResult,
  GitWorktreeExecOptions
} from '../worktree-operation-options'
import { gitExecOptions, worktreeAddTimeoutMessage } from '../worktree-operation-options'
import { bumpWorktreeScanGeneration } from '../catalog/worktree-scan-cache'
import { assertNoPendingWorktreeRemovalConflict } from '../../../workspaces/removal/worktree-removal-table'
import { createWorktreeCheckoutProgressReader } from './worktree-checkout-progress'
import { runWorktreeAddWithMissingRegistrationRecovery } from './worktree-add-missing-registration'

export type WorktreeAddBaseContext = Pick<AddWorktreeResult, 'localBaseRefUpdateSuggestion'> & {
  effectiveBase: string
  effectiveBaseOid?: string
  /** Never rejects; refresh can overlap creation from the remote-tracking commit. */
  pendingLocalBaseRefRefresh?: Promise<LocalBaseRefRefreshResult | undefined>
  /** Call once the create succeeded; updates a checked-out base in the background. */
  updateCheckedOutLocalBase?: () => void
}

export async function resolveWorktreeAddBaseContext(
  repoPath: string,
  baseBranch: string,
  refreshLocalBaseRef: boolean,
  options: AddWorktreeOptions,
  createdBranch: string
): Promise<WorktreeAddBaseContext> {
  const { verifiedBase } = options
  const { effectiveBase, effectiveBaseOid } =
    verifiedBase?.baseBranch === baseBranch && !options.remoteTrackingBase
      ? verifiedBase
      : await resolveEffectiveWorktreeBase(
          repoPath,
          baseBranch,
          options.remoteTrackingBase,
          options
        )
  // -b rejects existing branches; refreshing the branch it creates would race its own ref write.
  const createsLocalBaseBranch =
    parseRemoteTrackingLocalBaseRef(baseBranch, effectiveBase, options.remoteTrackingBase)
      ?.localBranch === createdBranch
  const verifiedOid = effectiveBaseOid ?? undefined
  const refreshesLocalBase = refreshLocalBaseRef && !createsLocalBaseBranch
  const suggestsLocalBaseUpdate = !refreshLocalBaseRef && options.suggestLocalBaseRefUpdate
  // Base-ref refresh/suggestion only runs on opted-in creates; keep it out of eager main.
  const baseRefresh =
    refreshesLocalBase || suggestsLocalBaseUpdate ? await import('./worktree-base-refresh') : null
  const pendingLocalBaseRefRefresh =
    refreshesLocalBase && baseRefresh
      ? baseRefresh
          .refreshLocalBaseRefForWorktreeCreate(
            repoPath,
            baseBranch,
            effectiveBase,
            options.remoteTrackingBase,
            options,
            verifiedOid
          )
          .catch((error: unknown) => {
            // An advisory refresh must not fail a checkout that may already have succeeded.
            console.warn('addWorktree: local base ref refresh failed unexpectedly', error)
            return undefined
          })
      : undefined
  const localBaseRefUpdateSuggestion =
    suggestsLocalBaseUpdate && baseRefresh
      ? await baseRefresh.getLocalBaseRefUpdateSuggestionForWorktreeCreate(
          repoPath,
          baseBranch,
          effectiveBase,
          options.remoteTrackingBase,
          options,
          verifiedOid
        )
      : undefined
  return {
    effectiveBase,
    // Share the verified commit OID across checkout, prepared finalization, and local base refresh.
    ...(verifiedOid ? { effectiveBaseOid: verifiedOid } : {}),
    ...(pendingLocalBaseRefRefresh && baseRefresh
      ? {
          pendingLocalBaseRefRefresh,
          updateCheckedOutLocalBase: () =>
            baseRefresh.fastForwardCheckedOutLocalBaseAfterCreate(
              repoPath,
              baseBranch,
              effectiveBase,
              options,
              verifiedOid
            )
        }
      : {}),
    ...(localBaseRefUpdateSuggestion ? { localBaseRefUpdateSuggestion } : {})
  }
}

export async function persistWorktreeCreationBase(
  worktreePath: string,
  branch: string,
  effectiveBase: string,
  options: GitWorktreeExecOptions = {}
): Promise<void> {
  const configKey = `branch.${branch}.base`
  try {
    await gitConfigWrite(
      ['config', '--local', '--replace-all', configKey, effectiveBase],
      worktreePath,
      options
    )
  } catch (error) {
    console.warn(`addWorktree: failed to set ${configKey} for ${worktreePath}`, error)
    try {
      // Clear stale lineage if replacing reused branch metadata fails.
      await gitConfigWrite(['config', '--local', '--unset-all', configKey], worktreePath, options)
    } catch (unsetError) {
      console.warn(
        `addWorktree: failed to unset stale ${configKey} for ${worktreePath}`,
        unsetError
      )
    }
  }
}

export async function configurePushAutoSetupRemote(
  worktreePath: string,
  options: GitWorktreeExecOptions
): Promise<void> {
  try {
    // Honor explicit config at any scope.
    let alreadySet = false
    try {
      await gitExecFileAsync(['config', '--get', 'push.autoSetupRemote'], {
        ...gitExecOptions(worktreePath, options)
      })
      alreadySet = true
    } catch (readError) {
      // Why: exit 1 means unset; other codes are real read failures and must not overwrite config.
      const code = (readError as { code?: unknown })?.code
      if (code !== 1) {
        throw readError
      }
    }
    if (!alreadySet) {
      await gitConfigWrite(
        ['config', '--local', 'push.autoSetupRemote', 'true'],
        worktreePath,
        options
      )
    }
  } catch (error) {
    console.warn(`addWorktree: failed to set push.autoSetupRemote for ${worktreePath}`, error)
  }
}

/** Track a same-name remote base; other newly created branches stay untracked. */
export async function trackSameNameRemoteBase(
  worktreePath: string,
  branch: string,
  baseBranch: string,
  effectiveBase: string,
  options: AddWorktreeOptions
): Promise<boolean> {
  if (!effectiveBase.startsWith('refs/remotes/')) {
    return false
  }
  const parsed = parseRemoteTrackingLocalBaseRef(
    baseBranch,
    effectiveBase,
    options.remoteTrackingBase
  )
  if (parsed?.localBranch !== branch) {
    return false
  }
  try {
    // Git 1.8+ resolves slash-containing remote names via fetch refspecs without another probe.
    await gitConfigWrite(
      ['branch', '--set-upstream-to', effectiveBase, branch],
      worktreePath,
      options
    )
    return true
  } catch (error) {
    console.warn(`addWorktree: failed to track ${effectiveBase} for ${branch}`, error)
    return false
  }
}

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
      // Pin probed or literal full commit OIDs with ^{commit} so an OID-named tag cannot hijack worktree add.
      startPoint = formatWorktreeStartPoint(effectiveBase, baseContext.effectiveBaseOid)
      args.push(startPoint)
    }
  }
  // Read Git's existing stderr meter without requesting extra progress output.
  const checkoutProgress =
    options.onCheckoutProgress && !noCheckout
      ? createWorktreeCheckoutProgressReader(options.onCheckoutProgress)
      : null
  try {
    await runWorktreeAddWithMissingRegistrationRecovery({
      repoPath,
      worktreePath,
      branch,
      base: baseContext ? { ...baseContext, startPoint } : undefined,
      addArgs: args,
      checkoutWorkersArgs,
      noCheckout,
      options,
      onStderr: checkoutProgress?.read
    })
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
