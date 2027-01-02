import { dirname } from 'node:path'
import { runStandalonePreparation } from './worktree-preparation-standalone'
import { performPreparedWorktreeFinalization } from './worktree-preparation-finalization-work'
import { readPreparedCheckoutConfig } from './worktree-cow-config-fingerprint'
import { checkoutWorkersGitArgs } from './checkout-workers-git-args'
import { seedPreparedCheckoutFromCowTemplate } from './worktree-cow-add'
import { getReadyCowTemplate } from './worktree-cow-template'
import { GitCommandTimeoutError } from '#shared/git/commands/git-command-timeout'
import { getGitCurrentBranchNameStrict } from '#shared/git/refs/git-current-branch'
import { resolveWorktreeAddBaseRef } from '#shared/worktree/base-refs/base-ref'
import type {
  AddWorktreeOptions,
  AddWorktreeResult,
  GitWorktreeExecOptions
} from '../worktree-operation-options'
import {
  gitExecOptions,
  resolveWorktreeAddTimeoutMs,
  WORKTREE_REMOVAL_REGISTRATION_TIMEOUT_MS
} from '../worktree-operation-options'
import {
  bumpPreparationWorktreeScanGeneration,
  bumpWorktreeScanGeneration
} from '../catalog/worktree-scan-cache'
import {
  gitCleanupOptions,
  performDiscardPreparedWorktree,
  reconcilePreparationLocation,
  discardPreparedWorktree as discardOwnedPreparation
} from './worktree-preparation-discard'
import { hasWorktreeBaseCommitRef } from './worktree-base-ref-probe'
import { WorktreePreparationOperation } from './worktree-preparation-operation'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { runWithGitReadCacheInvalidation } from '../../source-control/git-read-cache-invalidation'
import {
  unlockWorktreePreparation,
  verifyWorktreePreparationLockAtPath
} from './worktree-preparation-lock'
import {
  addLockedWorktreePreparation,
  WORKTREE_PREPARATION_NO_HOOKS_ARGS
} from './worktree-preparation-add'

type WorktreeCreateCheckout = {
  repoPath: string
  worktreePath: string
  baseBranch: string
  lockReason: string
  options?: GitWorktreeExecOptions
  beforeMaterialization?: Promise<void>
  operation?: WorktreePreparationOperation
  onLockPathResolved?: (lockPath: string) => void
}

export async function prepareWorktreeCreateCheckout({
  repoPath,
  worktreePath,
  baseBranch,
  lockReason,
  options = {},
  beforeMaterialization,
  operation,
  onLockPathResolved
}: WorktreeCreateCheckout): Promise<void> {
  if (!operation) {
    return runStandalonePreparation(options, (owned) =>
      prepareWorktreeCreateCheckout({
        repoPath,
        worktreePath,
        baseBranch,
        lockReason,
        options,
        beforeMaterialization,
        operation: owned,
        onLockPathResolved
      })
    )
  }
  options = operation.executionOptions()
  // Observe early rejection while registration runs; awaiting still reports the original error.
  void beforeMaterialization?.catch(() => {})
  try {
    await operation.withMaintenancePaused(() =>
      runWithGitReadCacheInvalidation(async () => {
        // Overlaps preparation; never rejects.
        const checkoutWorkersArgs = checkoutWorkersGitArgs(repoPath, options)
        const effectiveBase = await resolveWorktreeAddBaseRef(baseBranch, (qualifiedRef) =>
          hasWorktreeBaseCommitRef(repoPath, qualifiedRef, options)
        )
        options.signal?.throwIfAborted()
        const lockPath = await addLockedWorktreePreparation(
          repoPath,
          worktreePath,
          effectiveBase,
          lockReason,
          {
            ...options,
            timeout: resolveWorktreeAddTimeoutMs()
          },
          operation
        )
        onLockPathResolved?.(lockPath)
        await verifyWorktreePreparationLockAtPath(lockPath, lockReason, options.signal)
        let materializationBase = effectiveBase
        if (beforeMaterialization) {
          await operation.waitForMaterialization(beforeMaterialization)
          await verifyWorktreePreparationLockAtPath(lockPath, lockReason, options.signal)
          const { stdout } = await gitExecFileAsync(
            ['rev-parse', '--verify', `${effectiveBase}^{commit}`],
            gitExecOptions(repoPath, options)
          )
          materializationBase = stdout.trim()
          await verifyWorktreePreparationLockAtPath(lockPath, lockReason, options.signal)
        }
        // Read before the files are written, so a change during the checkout also counts as one.
        operation.checkoutConfig = await readPreparedCheckoutConfig(worktreePath, lockPath, options)
        const workers = await checkoutWorkersArgs
        options.signal?.throwIfAborted()
        // Prepared paths live under `<workspaceRoot>/.orca-preparing/<id>`.
        const workspaceRoot = dirname(dirname(worktreePath))
        const readyTemplate = getReadyCowTemplate(repoPath, workspaceRoot)
        const seededFromCow = readyTemplate
          ? await seedPreparedCheckoutFromCowTemplate({
              repoPath,
              workspaceRoot,
              worktreePath,
              dstGitDir: dirname(lockPath),
              materializationBase,
              options
            })
          : false
        if (!seededFromCow) {
          // Materialize with hooks disabled to defer all repo hooks until user submission.
          await gitExecFileAsync(
            [
              ...WORKTREE_PREPARATION_NO_HOOKS_ARGS,
              ...workers,
              'reset',
              '--hard',
              '--no-recurse-submodules',
              materializationBase
            ],
            {
              ...gitExecOptions(worktreePath, options),
              admissionClass: 'checkout',
              timeout: resolveWorktreeAddTimeoutMs()
            }
          )
        }
        await verifyWorktreePreparationLockAtPath(lockPath, lockReason, options.signal)
      })
    )
  } finally {
    // Hidden `.orca-preparing/` checkouts are filtered from visible catalogs; only fence raw scans.
    bumpPreparationWorktreeScanGeneration(repoPath)
  }
}

export { discardPreparedWorktree } from './worktree-preparation-discard'

export async function unlockPreparedWorktree(
  repoPath: string,
  worktreePath: string,
  options: GitWorktreeExecOptions = {},
  expectedLockReason: string
): Promise<void> {
  const cleanupGitOptions = {
    ...gitCleanupOptions(repoPath, options),
    timeout: options.timeout ?? WORKTREE_REMOVAL_REGISTRATION_TIMEOUT_MS
  }
  try {
    await runWithGitReadCacheInvalidation(async () => {
      await unlockWorktreePreparation(worktreePath, expectedLockReason, cleanupGitOptions)
    })
  } finally {
    // Unlocking a branch-attached checkout exposes it in visible catalogs.
    bumpWorktreeScanGeneration(repoPath)
  }
}

export type FinalizedPreparedWorktree = AddWorktreeResult & {
  preparedHeadReset: boolean
}

export { PreparedCheckoutBranchConfigError } from './worktree-preparation-finalization-work'

export class PreparedWorktreeFinalizationPendingError extends Error {
  constructor(readonly originalError: unknown) {
    super('The prepared checkout stays at its target path.', { cause: originalError })
  }
}

type FinalizePreparedWorktreeArgs = {
  repoPath: string
  preparedPath: string
  worktreePath: string
  branch: string
  baseBranch: string
  refreshLocalBaseRef?: boolean
  options?: AddWorktreeOptions
  expectedLockReason: string
  operation?: WorktreePreparationOperation
  knownLockPath?: string
}

export async function finalizePreparedWorktree({
  repoPath,
  preparedPath,
  worktreePath,
  branch,
  baseBranch,
  refreshLocalBaseRef = false,
  options = {},
  expectedLockReason,
  operation,
  knownLockPath
}: FinalizePreparedWorktreeArgs): Promise<FinalizedPreparedWorktree> {
  const owner = operation ?? new WorktreePreparationOperation(options)
  let pendingTarget = false
  const captured: { lockPath?: string; targetWriter: boolean; branchAttached?: boolean } = {
    targetWriter: false
  }
  if (!operation) {
    owner.setDiscard((cleanupOptions) =>
      discardOwnedPreparation(repoPath, preparedPath, cleanupOptions, expectedLockReason)
    )
  }
  try {
    const result = await owner.supervise(options, (ownedOptions) =>
      performPreparedWorktreeFinalization({
        repoPath,
        preparedPath,
        worktreePath,
        branch,
        baseBranch,
        refreshLocalBaseRef,
        options: { ...options, ...ownedOptions },
        expectedLockReason,
        operation: owner,
        captured,
        knownLockPath
      })
    )
    await owner.physicalSettlement()
    owner.finishFinalization('disposed')
    return result
  } catch (error) {
    // A timeout after the branch was attached has already waited for the hook.
    const settled =
      !(captured.branchAttached && error instanceof GitCommandTimeoutError) &&
      (await owner.waitForPhysicalSettlement())
    if (captured.lockPath) {
      owner.setDiscard(async (cleanupOptions) => {
        if (!captured.lockPath) {
          return 'revoked'
        }
        const location = await reconcilePreparationLocation(
          captured.lockPath,
          preparedPath,
          worktreePath,
          expectedLockReason,
          cleanupOptions
        )
        if (location === 'hidden') {
          return discardOwnedPreparation(
            repoPath,
            preparedPath,
            cleanupOptions,
            expectedLockReason,
            captured.lockPath
          )
        }
        return location === 'target' || location === 'unknown' ? 'revoked' : location
      })
    }
    if (settled && captured.lockPath) {
      const location = await reconcilePreparationLocation(
        captured.lockPath,
        preparedPath,
        worktreePath,
        expectedLockReason,
        options
      )
      // Once the branch was attached, the files and commits may be a hook's.
      captured.branchAttached ||=
        location === 'target' &&
        (await getGitCurrentBranchNameStrict((args) =>
          gitExecFileAsync(args, gitCleanupOptions(worktreePath, options))
        ).catch(() => branch)) !== null
      if (location === 'target' && !captured.branchAttached) {
        let eligible = true
        const rollback = owner.supervise(
          {
            ...options,
            signal: undefined,
            canStart: () => eligible && options.canStart?.() !== false
          },
          (rollbackOptions) =>
            performDiscardPreparedWorktree(
              repoPath,
              worktreePath,
              rollbackOptions,
              expectedLockReason,
              captured.lockPath
            ),
          true
        )
        void rollback.catch(() => {})
        pendingTarget = !(await owner.waitForPhysicalSettlement(() => {
          eligible = false
        }))
        eligible = false
        if (!pendingTarget && (await rollback.catch(() => null)) === 'removed') {
          owner.finishFinalization('disposed')
        }
      }
    } else {
      pendingTarget = captured.targetWriter
    }
    owner.finishFinalization(!settled || pendingTarget ? 'pending' : 'failed')
    if (!operation) {
      await owner.discard()
    }
    if ((pendingTarget || captured.branchAttached) && operation) {
      throw new PreparedWorktreeFinalizationPendingError(error)
    }
    throw error
  } finally {
    owner.finishFinalization()
  }
}
