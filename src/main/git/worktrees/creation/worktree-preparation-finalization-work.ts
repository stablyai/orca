import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { wslDistroForCommand } from '#shared/file-access/wsl-paths'
import { checkoutWorkersGitArgs } from './checkout-workers-git-args'
import type { AddWorktreeOptions } from '../worktree-operation-options'
import { gitExecOptions, resolveWorktreeAddTimeoutMs } from '../worktree-operation-options'
import {
  configurePushAutoSetupRemote,
  persistWorktreeCreationBase,
  resolveWorktreeAddBaseContext,
  trackSameNameRemoteBase
} from './worktree-add'
import type { WorktreeAddBaseContext } from './worktree-add-base-config'
import { bumpWorktreeScanGeneration as notifyPreparedWorktreeMutation } from '../catalog/worktree-scan-cache'
import type { WorktreePreparationOperation } from './worktree-preparation-operation'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { supportsGitHookRun } from './git-hook-run-support'
import {
  hasBranchConditionalConfigInclude,
  readPreparedCheckoutConfig
} from './worktree-cow-config-fingerprint'
import { runWithGitReadCacheInvalidation } from '../../source-control/git-read-cache-invalidation'
import { invalidateWslLinkedWorktreeGitRouting } from '../../command-runner/host-routing/wsl-linked-worktree-git-routing'
import {
  unlockWorktreePreparationAtPath,
  verifyWorktreePreparationLock,
  verifyWorktreePreparationLockAtPath
} from './worktree-preparation-lock'
import { unlinkPreparationOwnershipMarker } from './worktree-preparation-ownership-marker'
import { resolveWorktreeBaseCommitOid } from './worktree-base-ref-probe'
import type { FinalizedPreparedWorktree } from './worktree-create-preparation'

const HEX_OID_PATTERN = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/

/** Expected miss: the workspace may have other Git settings than its files were written with. */
export class PreparedCheckoutBranchConfigError extends Error {
  constructor() {
    super('Git checkout configuration may differ on the target branch.')
  }
}

async function readDetachedPreparedHeadOid(
  preparedPath: string,
  lockPath: string,
  options: AddWorktreeOptions
): Promise<string> {
  if (!wslDistroForCommand(preparedPath, options.wslDistro)) {
    try {
      const rawHead = (await readFile(join(dirname(lockPath), 'HEAD'), 'utf8')).trim()
      if (HEX_OID_PATTERN.test(rawHead)) {
        return rawHead
      }
    } catch {
      // Fall back to Git if the metadata file cannot be read directly.
    }
  }
  const { stdout } = await gitExecFileAsync(
    ['rev-parse', '--verify', 'HEAD'],
    gitExecOptions(preparedPath, options)
  )
  return stdout.trim()
}

/**
 * Attach a new branch at targetHead without re-scanning the already-materialized tree.
 * Delegates post-checkout hook discovery/execution to `git hook run --ignore-missing` (Git >= 2.36)
 * so `~` hooksPath, worktreeConfig, Windows `.exe` hooks, and Git 2.54+ config-defined hooks all work.
 */
async function attachPreparedBranch(
  worktreePath: string,
  branch: string,
  targetHead: string,
  canUseGitHookRun: boolean,
  options: AddWorktreeOptions
): Promise<void> {
  // Peel explicitly so a tag named after the full commit hex cannot redirect checkout/branch creation.
  const targetCommit = `${targetHead}^{commit}`
  if (!canUseGitHookRun) {
    await gitExecFileAsync(
      ['checkout', '--no-track', '-b', branch, targetCommit],
      gitExecOptions(worktreePath, options)
    )
    return
  }

  // `git branch --no-track` validates the ref name and atomically refuses an existing branch.
  await gitExecFileAsync(
    ['branch', '--no-track', '--', branch, targetCommit],
    gitExecOptions(worktreePath, options)
  )
  try {
    await gitExecFileAsync(
      [
        'symbolic-ref',
        '-m',
        `checkout: moving from ${targetHead} to ${branch}`,
        'HEAD',
        `refs/heads/${branch}`
      ],
      gitExecOptions(worktreePath, options)
    )
  } catch (error) {
    // Delete the just-created detached branch (guarded by targetHead) so fallback `worktree add -b` does not collide.
    await gitExecFileAsync(
      ['update-ref', '-d', `refs/heads/${branch}`, targetHead],
      gitExecOptions(worktreePath, { ...options, signal: undefined })
    ).catch(() => {})
    throw error
  }

  // Pass null old-OID to match native `git worktree add` for a brand-new checkout; propagate hook failures/aborts.
  const nullOid = '0'.repeat(targetHead.length)
  await gitExecFileAsync(
    ['hook', 'run', '--ignore-missing', 'post-checkout', '--', nullOid, targetHead, '1'],
    gitExecOptions(worktreePath, options)
  )
}

async function checkoutConfigMayDiffer(
  preparedPath: string,
  lockPath: string,
  operation: WorktreePreparationOperation,
  options: AddWorktreeOptions
): Promise<boolean> {
  const [branchInclude, config] = await Promise.allSettled([
    hasBranchConditionalConfigInclude(preparedPath, options),
    readPreparedCheckoutConfig(preparedPath, lockPath, options)
  ])
  if (branchInclude.status === 'rejected') {
    throw branchInclude.reason
  }
  return (
    branchInclude.value ||
    config.status === 'rejected' ||
    config.value === null ||
    // A relative core.attributesFile the checkout itself wrote also differs: later resets would apply it to only some files.
    config.value !== operation.checkoutConfig
  )
}

type PreparedWorktreeFinalization = {
  repoPath: string
  preparedPath: string
  worktreePath: string
  branch: string
  baseBranch: string
  refreshLocalBaseRef?: boolean
  options?: AddWorktreeOptions
  expectedLockReason: string
  operation: WorktreePreparationOperation
  captured: { lockPath?: string; targetWriter: boolean }
  knownLockPath?: string
}

type FinalizationTarget = {
  baseContext: WorktreeAddBaseContext
  targetHead: string
}

async function resolveFinalizationTarget(
  {
    repoPath,
    branch,
    baseBranch,
    refreshLocalBaseRef = false,
    operation
  }: PreparedWorktreeFinalization,
  options: AddWorktreeOptions
): Promise<FinalizationTarget> {
  const baseContext = await resolveWorktreeAddBaseContext(
    repoPath,
    baseBranch,
    refreshLocalBaseRef,
    options,
    branch
  )
  if (baseContext.pendingLocalBaseRefRefresh) {
    operation.trackWriter(baseContext.pendingLocalBaseRefRefresh)
  }
  const targetHead =
    baseContext.effectiveBaseOid ??
    (await resolveWorktreeBaseCommitOid(repoPath, baseContext.effectiveBase, options))
  if (!targetHead) {
    throw new Error(`Base ref "${baseContext.effectiveBase}" could not be resolved to a commit.`)
  }
  return { baseContext, targetHead }
}

// The three helpers below are not async: an async wrapper would add a wait between a check and the step after it.

/** Reads everything that decides the finalization at once; nothing of the checkout is written yet. */
function readFinalizationFacts(
  finalization: PreparedWorktreeFinalization,
  lockPath: string,
  options: AddWorktreeOptions
): Promise<
  [
    PromiseSettledResult<FinalizationTarget>,
    PromiseSettledResult<string>,
    PromiseSettledResult<boolean>,
    PromiseSettledResult<boolean>
  ]
> {
  const { preparedPath, operation } = finalization
  return Promise.allSettled([
    resolveFinalizationTarget(finalization, options),
    readDetachedPreparedHeadOid(preparedPath, lockPath, options),
    supportsGitHookRun(preparedPath, options),
    checkoutConfigMayDiffer(preparedPath, lockPath, operation, options)
  ])
}

type PreparationVerdict = { usable: true; head: string } | { usable: false; reason: unknown }

function judgePreparation(
  preparedHead: PromiseSettledResult<string>,
  configMayDiffer: PromiseSettledResult<boolean>
): PreparationVerdict {
  if (preparedHead.status === 'rejected') {
    return { usable: false, reason: preparedHead.reason }
  }
  if (configMayDiffer.status === 'rejected') {
    return { usable: false, reason: configMayDiffer.reason }
  }
  if (configMayDiffer.value) {
    return { usable: false, reason: new PreparedCheckoutBranchConfigError() }
  }
  return { usable: true, head: preparedHead.value }
}

function movePreparedCheckout(
  { repoPath, preparedPath, worktreePath, captured }: PreparedWorktreeFinalization,
  options: AddWorktreeOptions
): Promise<unknown> {
  // Git >= 2.25 needs two force flags to move a locked preparation without losing its lock reason.
  return gitExecFileAsync(['worktree', 'move', '-f', '-f', preparedPath, worktreePath], {
    ...gitExecOptions(repoPath, options),
    observeChildTermination: (terminated, writes) => {
      if (writes) {
        captured.targetWriter = true
      }
      options.observeChildTermination?.(terminated, writes)
    }
  })
}

/** The steps under the preparation's lock, one after the other. */
async function finalizeLockedPreparation(
  finalization: PreparedWorktreeFinalization,
  options: AddWorktreeOptions
): Promise<FinalizedPreparedWorktree> {
  const { repoPath, preparedPath, worktreePath, branch, baseBranch } = finalization
  const { expectedLockReason, operation, captured } = finalization
  let lockPath = finalization.knownLockPath
  if (lockPath) {
    try {
      await verifyWorktreePreparationLockAtPath(lockPath, expectedLockReason, options.signal)
    } catch {
      lockPath = undefined
    }
  }
  const ownedLockPath =
    lockPath || (await verifyWorktreePreparationLock(preparedPath, expectedLockReason, options))
  captured.lockPath = ownedLockPath
  const verifyOwnership = (): Promise<void> =>
    verifyWorktreePreparationLockAtPath(ownedLockPath, expectedLockReason, options.signal)

  const [target, preparedHead, hookRun, configMayDiffer] = await readFinalizationFacts(
    finalization,
    ownedLockPath,
    options
  )
  // Settle both reads before failure cleanup can remove the prepared checkout.
  if (target.status === 'rejected') {
    throw target.reason
  }
  const { baseContext, targetHead } = target.value
  const preparation = judgePreparation(preparedHead, configMayDiffer)
  if (!preparation.usable) {
    await baseContext.pendingLocalBaseRefRefresh
    throw preparation.reason
  }
  const canUseGitHookRun = hookRun.status === 'fulfilled' && hookRun.value
  const preparedHeadReset = preparation.head !== targetHead
  if (preparedHeadReset) {
    await verifyOwnership()
    await gitExecFileAsync(
      [...(await checkoutWorkersGitArgs(repoPath, options)), 'reset', '--hard', targetHead],
      { ...gitExecOptions(preparedPath, options), admissionClass: 'checkout' }
    )
  }

  try {
    try {
      await verifyOwnership()
      await movePreparedCheckout(finalization, options)
    } finally {
      // The move rewrites both `.git` markers, and a failure can have rewritten one.
      invalidateWslLinkedWorktreeGitRouting(preparedPath)
      invalidateWslLinkedWorktreeGitRouting(worktreePath)
    }
    await unlinkPreparationOwnershipMarker(preparedPath, expectedLockReason, options)
    await verifyOwnership()
    await attachPreparedBranch(worktreePath, branch, targetHead, canUseGitHookRun, options)
    await verifyOwnership()
    const { effectiveBase } = baseContext
    await persistWorktreeCreationBase(worktreePath, branch, effectiveBase, options)
    await trackSameNameRemoteBase(worktreePath, branch, baseBranch, effectiveBase, options)
    await configurePushAutoSetupRemote(worktreePath, options)
    await unlockWorktreePreparationAtPath(
      ownedLockPath,
      expectedLockReason,
      options.signal,
      operation
    )
  } catch (error) {
    await baseContext.pendingLocalBaseRefRefresh
    throw error
  }
  // Advisory refresh may settle after finalization; it never determines checkout contents.
  const localBaseRefRefresh = await baseContext.pendingLocalBaseRefRefresh
  const { localBaseRefUpdateSuggestion } = baseContext
  baseContext.updateCheckedOutLocalBase?.()
  return {
    preparedHeadReset,
    ...(localBaseRefRefresh ? { localBaseRefRefresh } : {}),
    ...(localBaseRefUpdateSuggestion ? { localBaseRefUpdateSuggestion } : {})
  }
}

export async function performPreparedWorktreeFinalization(
  finalization: PreparedWorktreeFinalization
): Promise<FinalizedPreparedWorktree> {
  const { options = {} } = finalization
  const finalizeGitOptions: AddWorktreeOptions = {
    ...options,
    timeout: options.timeout ?? resolveWorktreeAddTimeoutMs()
  }
  try {
    return await runWithGitReadCacheInvalidation(() =>
      finalizeLockedPreparation(finalization, finalizeGitOptions)
    )
  } finally {
    notifyPreparedWorktreeMutation(finalization.repoPath)
  }
}
