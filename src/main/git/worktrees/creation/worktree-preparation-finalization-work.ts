import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { wslDistroForCommand } from '#shared/file-access/wsl-paths'
import {
  printedCheckedOutBranch,
  runCheckoutHook,
  runGitKeepingFailedHook
} from './checkout-hook-failure'
import { checkoutWorkersGitArgs } from './checkout-workers-git-args'
import type { AddWorktreeOptions } from '../worktree-operation-options'
import { gitExecOptions, resolveWorktreeAddTimeoutMs } from '../worktree-operation-options'
import {
  configurePushAutoSetupRemote,
  persistWorktreeCreationBase,
  resolveWorktreeAddBaseContext,
  trackSameNameRemoteBase
} from './worktree-add'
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
  options: AddWorktreeOptions,
  captured: PreparedWorktreeFinalization['captured']
): Promise<string | undefined> {
  // Peel explicitly so a tag named after the full commit hex cannot redirect checkout/branch creation.
  const targetCommit = `${targetHead}^{commit}`
  if (!canUseGitHookRun) {
    const hookWarning = await runGitKeepingFailedHook(
      printedCheckedOutBranch,
      ['checkout', '--no-track', '-b', branch, targetCommit],
      gitExecOptions(worktreePath, options)
    )
    captured.branchAttached = true
    return hookWarning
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

  captured.branchAttached = true
  return runCheckoutHook(worktreePath, targetHead, options)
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
  captured: { lockPath?: string; targetWriter: boolean; branchAttached?: boolean }
  knownLockPath?: string
}

export async function performPreparedWorktreeFinalization({
  repoPath,
  preparedPath,
  worktreePath,
  branch,
  baseBranch,
  refreshLocalBaseRef = false,
  options = {},
  expectedLockReason,
  operation,
  captured,
  knownLockPath
}: PreparedWorktreeFinalization): Promise<FinalizedPreparedWorktree> {
  const finalizeGitOptions: AddWorktreeOptions = {
    ...options,
    timeout: options.timeout ?? resolveWorktreeAddTimeoutMs()
  }
  try {
    return await runWithGitReadCacheInvalidation(async () => {
      let lockPath: string
      if (knownLockPath) {
        try {
          await verifyWorktreePreparationLockAtPath(
            knownLockPath,
            expectedLockReason,
            finalizeGitOptions.signal
          )
          lockPath = knownLockPath
        } catch {
          lockPath = await verifyWorktreePreparationLock(
            preparedPath,
            expectedLockReason,
            finalizeGitOptions
          )
        }
      } else {
        lockPath = await verifyWorktreePreparationLock(
          preparedPath,
          expectedLockReason,
          finalizeGitOptions
        )
      }
      captured.lockPath = lockPath
      const verifyOwnership = (): Promise<void> =>
        verifyWorktreePreparationLockAtPath(lockPath, expectedLockReason, finalizeGitOptions.signal)
      const [targetResult, preparedResult, hookRunResult, configProbe] = await Promise.allSettled([
        (async () => {
          const baseContext = await resolveWorktreeAddBaseContext(
            repoPath,
            baseBranch,
            refreshLocalBaseRef,
            finalizeGitOptions,
            branch
          )
          if (baseContext.pendingLocalBaseRefRefresh) {
            operation.trackWriter(baseContext.pendingLocalBaseRefRefresh)
          }
          const targetHead =
            baseContext.effectiveBaseOid ??
            (await resolveWorktreeBaseCommitOid(
              repoPath,
              baseContext.effectiveBase,
              finalizeGitOptions
            ))
          if (!targetHead) {
            throw new Error(
              `Base ref "${baseContext.effectiveBase}" could not be resolved to a commit.`
            )
          }
          return { baseContext, targetHead }
        })(),
        readDetachedPreparedHeadOid(preparedPath, lockPath, finalizeGitOptions),
        supportsGitHookRun(preparedPath, finalizeGitOptions),
        checkoutConfigMayDiffer(preparedPath, lockPath, operation, finalizeGitOptions)
      ])
      // Settle both reads before failure cleanup can remove the prepared checkout.
      if (targetResult.status === 'rejected') {
        throw targetResult.reason
      }
      const { baseContext, targetHead } = targetResult.value
      if (preparedResult.status === 'rejected') {
        await baseContext.pendingLocalBaseRefRefresh
        throw preparedResult.reason
      }
      if (configProbe.status === 'rejected') {
        await baseContext.pendingLocalBaseRefRefresh
        throw configProbe.reason
      }
      if (configProbe.value) {
        await baseContext.pendingLocalBaseRefRefresh
        throw new PreparedCheckoutBranchConfigError()
      }
      const canUseGitHookRun = hookRunResult.status === 'fulfilled' && hookRunResult.value
      const preparedHeadReset = preparedResult.value !== targetHead
      if (preparedHeadReset) {
        await verifyOwnership()
        await gitExecFileAsync(
          [
            ...(await checkoutWorkersGitArgs(repoPath, finalizeGitOptions)),
            'reset',
            '--hard',
            targetHead
          ],
          { ...gitExecOptions(preparedPath, finalizeGitOptions), admissionClass: 'checkout' }
        )
      }

      let checkoutHookWarning: string | undefined
      try {
        try {
          await verifyOwnership()
          // Git >= 2.25 needs two force flags to move a locked preparation without losing its lock reason.
          await gitExecFileAsync(['worktree', 'move', '-f', '-f', preparedPath, worktreePath], {
            ...gitExecOptions(repoPath, finalizeGitOptions),
            observeChildTermination: (terminated, writes) => {
              if (writes) {
                captured.targetWriter = true
              }
              finalizeGitOptions.observeChildTermination?.(terminated, writes)
            }
          })
        } finally {
          // The move rewrites both `.git` markers, and a failure can have rewritten one.
          invalidateWslLinkedWorktreeGitRouting(preparedPath)
          invalidateWslLinkedWorktreeGitRouting(worktreePath)
        }
        await unlinkPreparationOwnershipMarker(preparedPath, expectedLockReason, finalizeGitOptions)
        await verifyOwnership()
        checkoutHookWarning = await attachPreparedBranch(
          worktreePath,
          branch,
          targetHead,
          canUseGitHookRun,
          finalizeGitOptions,
          captured
        )
        await verifyOwnership()
        await persistWorktreeCreationBase(
          worktreePath,
          branch,
          baseContext.effectiveBase,
          finalizeGitOptions
        )
        await trackSameNameRemoteBase(
          worktreePath,
          branch,
          baseBranch,
          baseContext.effectiveBase,
          finalizeGitOptions
        )
        await configurePushAutoSetupRemote(worktreePath, finalizeGitOptions)
        await unlockWorktreePreparationAtPath(
          lockPath,
          expectedLockReason,
          finalizeGitOptions.signal,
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
        ...(checkoutHookWarning ? { checkoutHookWarning } : {}),
        ...(localBaseRefRefresh ? { localBaseRefRefresh } : {}),
        ...(localBaseRefUpdateSuggestion ? { localBaseRefUpdateSuggestion } : {})
      }
    })
  } finally {
    notifyPreparedWorktreeMutation(repoPath)
  }
}
