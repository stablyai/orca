import { runStandalonePreparation } from './worktree-preparation-standalone'
import { lstat } from 'node:fs/promises'
import { isUnsupportedWorktreeAddLockReasonError } from '#shared/git/worktrees/git-worktree-command-capabilities'
import { resolveWorktreeHostPath } from '#shared/git/metadata/git-metadata-path'
import { toHostFilesystemPath } from '../../../filesystem/host-tree-removal'
import { withLocalGitCapabilityCacheForExecution } from '../../command-runner/host-routing/git-capability-state'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { bumpWorktreeScanGeneration } from '../catalog/worktree-scan-cache'
import {
  getErrorCode,
  gitExecOptions,
  WORKTREE_REMOVAL_REGISTRATION_TIMEOUT_MS,
  type GitWorktreeExecOptions
} from '../worktree-operation-options'
import type { WorktreePreparationOperation } from './worktree-preparation-operation'
import {
  discardPreparedWorktree,
  type PreparationRemovalOutcome
} from './worktree-preparation-discard'
import {
  lockWorktreePreparation,
  readPreparationCheckoutIdentity,
  verifyWorktreePreparationLock,
  WorktreePreparationLockOwnershipError,
  writePreparationCheckoutIdentity
} from './worktree-preparation-lock'
import { invalidateWslLinkedWorktreeGitRouting } from '../../command-runner/host-routing/wsl-linked-worktree-git-routing'

/** Disable hooks and fsmonitor during speculative worktree preparation before the user clicks Create. */
export const WORKTREE_PREPARATION_NO_HOOKS_ARGS = [
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'hook.post-checkout.enabled=false',
  '-c',
  'hook.post-index-change.enabled=false',
  '-c',
  'hook.reference-transaction.enabled=false',
  '-c',
  'core.fsmonitor='
] as const

async function isAbsent(worktreePath: string, options: GitWorktreeExecOptions): Promise<boolean> {
  const hostPath = resolveWorktreeHostPath(worktreePath, options)
  if (!hostPath) {
    throw new Error('The prepared worktree path is empty')
  }
  try {
    await lstat(toHostFilesystemPath(hostPath))
    return false
  } catch (error) {
    if (getErrorCode(error) === 'ENOENT') {
      return true
    }
    throw error
  }
}

/** The owner has fenced its raw work and no add was issued for this unique path. */
export async function discardUnmaterializedPreparation(
  path: string,
  options: GitWorktreeExecOptions
): Promise<PreparationRemovalOutcome> {
  return (await isAbsent(path, options)) ? 'removed' : 'revoked'
}

export async function addLockedWorktreePreparation(
  repoPath: string,
  worktreePath: string,
  baseRef: string,
  lockReason: string,
  options: GitWorktreeExecOptions,
  operation?: WorktreePreparationOperation
): Promise<string> {
  if (!operation) {
    return runStandalonePreparation(options, (owned) =>
      owned.withMaintenancePaused(() =>
        addLockedWorktreePreparation(
          repoPath,
          worktreePath,
          baseRef,
          lockReason,
          owned.executionOptions(),
          owned
        )
      )
    )
  }
  return withLocalGitCapabilityCacheForExecution(
    { cwd: repoPath, wslDistro: options.wslDistro, signal: options.signal },
    async (capabilities) => {
      options.signal?.throwIfAborted()
      const initiallyAbsent = await isAbsent(worktreePath, options)
      options.signal?.throwIfAborted()
      let issued = false
      const add = async (lockArgs: string[]): Promise<void> => {
        options.signal?.throwIfAborted()
        try {
          await gitExecFileAsync(
            [
              ...WORKTREE_PREPARATION_NO_HOOKS_ARGS,
              'worktree',
              'add',
              '--detach',
              '--no-checkout',
              ...lockArgs,
              '--',
              worktreePath,
              baseRef
            ],
            {
              ...gitExecOptions(repoPath, options),
              observeChildTermination: (terminated, writes) => {
                if (writes) {
                  issued = true
                  operation.setDiscard((cleanupOptions) =>
                    discardPreparedWorktree(
                      repoPath,
                      worktreePath,
                      cleanupOptions,
                      lockReason,
                      initiallyAbsent ? null : undefined
                    )
                  )
                }
                options.observeChildTermination?.(terminated, writes)
              }
            }
          )
        } finally {
          invalidateWslLinkedWorktreeGitRouting(worktreePath)
        }
      }
      return capabilities.runWithFallback(
        'worktree-add-lock-reason',
        async () => {
          let added = false
          try {
            await add(['--lock', '--reason', lockReason])
            added = true
            const identity = await readPreparationCheckoutIdentity(worktreePath, options)
            const lockPath = await verifyWorktreePreparationLock(worktreePath, lockReason, options)
            operation.setDiscard((cleanupOptions) =>
              discardPreparedWorktree(repoPath, worktreePath, cleanupOptions, lockReason, lockPath)
            )
            await writePreparationCheckoutIdentity(lockPath, identity, operation, {
              worktreePath,
              lockReason,
              options
            })
            return lockPath
          } catch (error) {
            if (!issued) {
              throw error
            }
            operation.setDiscard()
            // A canceled add can leave its marker; a pre-existing checkout is never ours to remove.
            if (
              (added || initiallyAbsent) &&
              !isUnsupportedWorktreeAddLockReasonError(error) &&
              !(error instanceof WorktreePreparationLockOwnershipError)
            ) {
              operation.setDiscard((cleanupOptions) =>
                discardPreparedWorktree(
                  repoPath,
                  worktreePath,
                  cleanupOptions,
                  lockReason,
                  initiallyAbsent ? null : undefined
                )
              )
            }
            throw error
          }
        },
        async () => {
          let added = false
          try {
            await add([])
            added = true
            const lockPath = await lockWorktreePreparation(
              worktreePath,
              lockReason,
              options,
              operation
            )
            operation.setDiscard((cleanupOptions) =>
              discardPreparedWorktree(repoPath, worktreePath, cleanupOptions, lockReason, lockPath)
            )
            return lockPath
          } catch (error) {
            if (!issued) {
              throw error
            }
            operation.setDiscard()
            if (
              added &&
              initiallyAbsent &&
              !(error instanceof WorktreePreparationLockOwnershipError)
            ) {
              // Single force reclaims our unlocked add while preserving any competing lock.
              operation.setDiscard((cleanupOptions) =>
                discardPreparedWorktree(repoPath, worktreePath, {
                  ...cleanupOptions,
                  timeout: WORKTREE_REMOVAL_REGISTRATION_TIMEOUT_MS
                })
              )
            }
            throw error
          } finally {
            // An add without --lock was listed as a visible checkout until locked.
            if (added) {
              bumpWorktreeScanGeneration(repoPath)
            }
          }
        },
        isUnsupportedWorktreeAddLockReasonError
      )
    }
  )
}
