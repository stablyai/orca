import type { WorktreePreparationOperation } from './worktree-preparation-operation'
import { checkoutWorkersGitArgs } from './checkout-workers-git-args'
import { withRepoRefMaintenancePaused } from '../../refs/maintenance/local-repo-ref-maintenance'
import { WORKTREE_PREPARATION_NO_HOOKS_ARGS } from './worktree-preparation-add'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { runWithGitReadCacheInvalidation } from '../../source-control/git-read-cache-invalidation'
import { bumpPreparationWorktreeScanGeneration as notifyPreparedWorktreeMutation } from '../catalog/worktree-scan-cache'
import {
  gitExecOptions,
  resolveWorktreeAddTimeoutMs,
  type GitWorktreeExecOptions
} from '../worktree-operation-options'
import {
  verifyWorktreePreparationLock,
  verifyWorktreePreparationLockAtPath
} from './worktree-preparation-lock'

type PreparedTipRefresh = {
  repoPath: string
  preparedPath: string
  canonicalBase: string
  lockReason: string
  options?: GitWorktreeExecOptions
  operation?: WorktreePreparationOperation
}

export async function refreshPreparedWorktreeTip({
  repoPath,
  preparedPath,
  canonicalBase,
  lockReason,
  options = {},
  operation
}: PreparedTipRefresh): Promise<void> {
  const refreshOptions = {
    ...(operation?.executionOptions() ?? options),
    timeout: options.timeout ?? resolveWorktreeAddTimeoutMs()
  }
  const run = async (): Promise<void> => {
    const lockPath = await verifyWorktreePreparationLock(preparedPath, lockReason, refreshOptions)
    const [target, prepared] = await Promise.allSettled([
      gitExecFileAsync(
        ['rev-parse', '--verify', `${canonicalBase}^{commit}`],
        gitExecOptions(repoPath, refreshOptions)
      ),
      gitExecFileAsync(
        ['rev-parse', '--verify', 'HEAD'],
        gitExecOptions(preparedPath, refreshOptions)
      )
    ])
    if (target.status === 'rejected') {
      throw target.reason
    }
    if (prepared.status === 'rejected') {
      throw prepared.reason
    }
    await verifyWorktreePreparationLockAtPath(lockPath, lockReason, refreshOptions.signal)
    const targetHead = target.value.stdout.trim()
    if (prepared.value.stdout.trim() === targetHead) {
      return
    }
    const checkoutWorkersArgs = await checkoutWorkersGitArgs(repoPath, refreshOptions)
    refreshOptions.signal?.throwIfAborted()
    if (operation?.isClaimed) {
      return
    }
    try {
      // Reset preserves detached HEAD and disables hooks before submit.
      await runWithGitReadCacheInvalidation(() =>
        gitExecFileAsync(
          [
            ...WORKTREE_PREPARATION_NO_HOOKS_ARGS,
            ...checkoutWorkersArgs,
            'reset',
            '--hard',
            '--no-recurse-submodules',
            targetHead
          ],
          {
            ...gitExecOptions(preparedPath, refreshOptions),
            admissionClass: 'checkout'
          }
        )
      )
      await verifyWorktreePreparationLockAtPath(lockPath, lockReason, refreshOptions.signal)
    } finally {
      notifyPreparedWorktreeMutation(repoPath)
    }
  }
  await (operation
    ? operation.withMaintenancePaused(run)
    : withRepoRefMaintenancePaused('worktree-prepare', run))
}
