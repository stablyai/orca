import { link, lstat, mkdtemp, rename, rmdir, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { wslDistroForCommand, toWindowsWslUncPath } from '#shared/file-access/wsl-paths'
import { throwIfSignalAborted } from '#shared/concurrency/abort-signal-reason'
import { gitEnvWithoutYesNoPrompt } from '../../command-runner/git-environment/git-no-prompt-env'
import type { RemoveWorktreeResult } from '#shared/worktree/create-types'
import {
  assertWorktreeUnlockedForRemoval,
  differentCheckoutAtPathError,
  isSubmoduleWorktreeRemovalRefusal,
  unconfirmedCheckoutAtPathError
} from '#shared/worktree/removal/removal'
import { readGitCommandFailureText } from '#shared/git/commands/git-command-failure-text'
import { enrichGitRemovalBusyError } from '../../../filesystem/host-tree-removal-failure'
import {
  inspectFinderCleanupRoot,
  readFinderCleanupRootId,
  removeUnregisteredHostCheckout
} from '../../../filesystem/host-tree-removal'
import { withSpan } from '../../../observability/tracer'
import { parseWslPath } from '../../../wsl/filesystem/unc-path-access'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { runWithGitReadCacheInvalidation } from '../../source-control/git-read-cache-invalidation'
import { withGitCatFileBatchPoolSuspended } from '../../source-control/diffs/git-cat-file-batch-pool'
import {
  deleteBranchAfterWorktreeRemoval,
  localBranchExists,
  readLiveLocalBranchHead
} from './worktree-branch-removal'
import {
  type DetachedHead,
  includeCommitsSinceListing,
  preserveDetachedHeadAfterWorktreeRemoval,
  readDetachedHeadBeforeRemoval,
  unsavedDetachedHeadResult
} from './detached-worktree-head-preservation'
import { invalidateWslLinkedWorktreeGitRouting } from '../../command-runner/host-routing/wsl-linked-worktree-git-routing'

import {
  type RemoveWorktreeOptions,
  WORKTREE_REMOVAL_REGISTRATION_TIMEOUT_MS,
  getErrorCode,
  gitExecOptions,
  normalizeLocalBranchRef
} from '../worktree-operation-options'
import { readWorktreeHeadOid, readWorktreeAdminHead } from '../catalog/worktree-list-reader'
import { areWorktreePathsEqual } from '../catalog/worktree-path-comparison'
import { withRepoRefMaintenancePaused } from '../../refs/maintenance/local-repo-ref-maintenance'
import { bumpWorktreeScanGeneration, listWorktreeGraph } from '../catalog/worktree-scan-cache'
import { invalidateSparseCheckoutState } from '../sparse-checkout/worktree-sparse-checkout-cache'
import { runUnderWorktreeDeleteLimit } from './worktree-delete-limit'
import {
  UNFORCED_WORKTREE_REMOVE_ARGS,
  assertNoUninitializedSubmoduleFile,
  recheckSubmoduleCheckoutBeforeForce
} from './worktree-removal-preflight'
import { removeUnusedSharedLinkExcludes } from '../content-paths/shared-link-excludes'
import { removeWindowsCheckout, usesNativeWindowsRemoval } from './windows-worktree-removal'
import { isWorktreePathMissing } from '../../../workspaces/removal/worktree-removal-safety'
import {
  readCheckoutMarkerIdentity,
  readCheckoutMarkerState,
  readCheckoutRootState
} from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import {
  needsWindowsWorktreeRegistrationRemoval,
  removeMissingWorktreeRegistration
} from './missing-worktree-registration-removal'
import {
  captureHostPreGitRemoveState,
  combineRemovalSignals,
  isGitFileWorktreePath,
  removeMarkerlessWorktreeDirectly,
  removePrunableWorktreeRegistration,
  tryRecoverMissingGitLinkRemovalError
} from './prunable-worktree-registration-removal'

export { localBranchExists, removeMissingWorktreeRegistration, removePrunableWorktreeRegistration }

const branchCleanupQueueByRepo = new Map<string, Promise<void>>()

export async function removeWorktree(
  repoPath: string,
  worktreePath: string,
  force = false,
  // Reserve forceBranchDelete for failed-creation rollback so user deletes preserve unmerged commits.
  options: RemoveWorktreeOptions = {}
): Promise<RemoveWorktreeResult> {
  const { writers, options: workerOptions } = trackRemovalWriters(options)
  let result!: RemoveWorktreeResult
  let failed = false
  let removeError: unknown
  try {
    // Wait out ref packing before deleting branches; suspend batch workers so Windows hits no handle locks.
    result = await withGitCatFileBatchPoolSuspended(() =>
      withRepoRefMaintenancePaused('worktree-remove', () =>
        runWithGitReadCacheInvalidation(() =>
          performRemoveWorktree(repoPath, worktreePath, force, workerOptions)
        )
      )
    )
  } catch (error) {
    failed = true
    removeError = error
  } finally {
    await Promise.all(writers)
    invalidateWslLinkedWorktreeGitRouting(worktreePath)
    invalidateSparseCheckoutState(repoPath, worktreePath)
    bumpWorktreeScanGeneration(repoPath)
  }
  if (failed) {
    const signal = combineRemovalSignals(workerOptions.signal, workerOptions.checkoutDeleteSignal)
    throw await enrichGitRemovalBusyError(worktreePath, removeError, { ...workerOptions, signal })
  }
  // The caller can purge path-keyed state on success, so check after branch cleanup.
  // Markerless admissions preserve non-empty folders, but still refuse if a live checkout appeared meanwhile.
  if (workerOptions.forbidAnyMarker) {
    if ((await readCheckoutMarkerState(worktreePath, workerOptions)).kind !== 'absent') {
      throw differentCheckoutAtPathError(worktreePath)
    }
  } else if (usesNativeWindowsRemoval(worktreePath, workerOptions)) {
    await assertWindowsCheckoutMissing(worktreePath)
  }
  await removeUnusedSharedLinkExcludes(repoPath, workerOptions)
  return result
}

async function performRemoveWorktree(
  repoPath: string,
  worktreePath: string,
  force = false,
  options: RemoveWorktreeOptions = {}
): Promise<RemoveWorktreeResult> {
  const removedWorktree =
    options.knownRemovedWorktree !== undefined
      ? options.knownRemovedWorktree
      : ((await listWorktreeGraph(repoPath, options)).find((worktree) =>
          areWorktreePathsEqual(worktree.path, worktreePath)
        ) ?? null)
  const branchName = normalizeLocalBranchRef(removedWorktree?.branch ?? '')
  const branchHead = removedWorktree?.head ?? ''
  // Failed-creation rollback (forceBranchDelete) discards its checkout; user deletes keep detached commits.
  let detached: DetachedHead = { head: branchName || options.forceBranchDelete ? '' : branchHead }

  // Enforce locks even for callers that bypass IPC/runtime preflight.
  assertWorktreeUnlockedForRemoval(removedWorktree ?? undefined)

  // Avoid default deadlines during large deletes.
  const finalizationOptions = {
    ...gitExecOptions(repoPath, options),
    ...gitEnvWithoutYesNoPrompt(),
    admissionExempt: true as const
  }
  const execOptions = {
    ...finalizationOptions,
    ...(options.checkoutDeleteSignal ? { signal: options.checkoutDeleteSignal } : {})
  }
  const args = force
    ? ['worktree', 'remove', '--force', '--', worktreePath]
    : [...UNFORCED_WORKTREE_REMOVE_ARGS, '--', worktreePath]
  const targetPath =
    removedWorktree && 'path' in removedWorktree && typeof removedWorktree.path === 'string'
      ? removedWorktree.path
      : worktreePath
  const combinedSignal = combineRemovalSignals(options.signal, options.checkoutDeleteSignal)
  const cleanupOptions = combinedSignal
    ? { ...options, signal: combinedSignal, force }
    : { ...options, force }

  const cleanupError = await runUnderWorktreeDeleteLimit(async () => {
    // Inside the slot: a checkout swapped in while this request queued must still be refused.
    await options.beforeCheckoutDelete?.()
    // Markerless admissions never invoke Git or native recursive deletion so a restored checkout cannot be deleted.
    if (options.forbidAnyMarker && !isGitFileWorktreePath(targetPath)) {
      await removeMarkerlessWorktreeDirectly(repoPath, targetPath, cleanupOptions)
      return undefined
    }
    detached = await readDetachedHeadBeforeRemoval(targetPath, detached.head, options)
    if (options.emptyCheckoutBranch) {
      await removeUninitializedCheckout(worktreePath, cleanupOptions)
      await removeMissingWorktreeRegistration(repoPath, worktreePath, {
        ...cleanupOptions,
        beforeDisposeStaged: async (admin) => {
          const head = await readWorktreeAdminHead(admin, cleanupOptions)
          if (
            head !== `ref: refs/heads/${options.emptyCheckoutBranch}` ||
            !(await isWorktreePathMissing(join(admin, 'index'))) ||
            !(await isWorktreePathMissing(join(admin, 'index.lock')))
          ) {
            throw unconfirmedCheckoutAtPathError(worktreePath)
          }
        }
      })
    } else if (usesNativeWindowsRemoval(worktreePath, options)) {
      const submodulesChecked = await removeWindowsCheckout(repoPath, worktreePath, force, {
        ...options,
        knownRemovedWorktree: await includeCommitsSinceListing(
          repoPath,
          removedWorktree,
          detached.head,
          options
        )
      })
      // Release only this administrative entry, and never override a newly acquired Git lock.
      if (await needsWindowsWorktreeRegistrationRemoval(repoPath, worktreePath, options)) {
        await assertWindowsCheckoutMissing(worktreePath)
        await removeMissingWorktreeRegistration(repoPath, worktreePath, {
          ...options,
          force: submodulesChecked
        })
      }
    } else {
      const { hadMarker, expectedRoot } = await captureHostPreGitRemoveState(targetPath, options)
      if (!force) {
        await assertNoUninitializedSubmoduleFile(targetPath, cleanupOptions)
      }
      try {
        await gitExecFileAsync(args, execOptions)
      } catch (error) {
        try {
          if (process.platform === 'darwin' && options.checkoutRootId) {
            await inspectFinderCleanupRoot(targetPath, options.checkoutRootId)
          }
          // Git refuses every checkout holding submodules; force only after rechecking nothing would be lost.
          const forceable =
            isSubmoduleWorktreeRemovalRefusal(readGitCommandFailureText(error)) &&
            (await recheckSubmoduleCheckoutBeforeForce(targetPath, cleanupOptions))
          if (!forceable) {
            if (
              await tryRecoverMissingGitLinkRemovalError({
                repoPath,
                targetPath,
                originalError: error,
                options: cleanupOptions,
                beforeCheckoutDelete: options.beforeCheckoutDelete,
                requireDirectoryRemoved: hadMarker
              })
            ) {
              return undefined
            }
            throw error
          }
          await options.beforeCheckoutDelete?.()
          // A detached commit made during the submodule check is absent from the recovery snapshot.
          if (detached.head) {
            const head = await readWorktreeHeadOid(targetPath, cleanupOptions)
            throwIfSignalAborted(combinedSignal)
            if (!head) {
              throw unconfirmedCheckoutAtPathError(targetPath)
            }
            if (head !== detached.head) {
              throw differentCheckoutAtPathError(targetPath)
            }
          }
          await gitExecFileAsync(['worktree', 'remove', '--force', '--', worktreePath], execOptions)
        } catch (failure) {
          // A nonzero exit can still leave detached commits without a checkout.
          if (
            detached.head &&
            process.platform === 'darwin' &&
            options.checkoutRootId &&
            failure instanceof Error &&
            ((await readFinderCleanupRootId(targetPath)) !== options.checkoutRootId ||
              (await isWorktreePathMissing(join(targetPath, '.git'))))
          ) {
            return failure
          }
          throw failure
        }
      }
      try {
        await removeCheckoutLeftByGit(worktreePath, options, expectedRoot)
      } catch (error) {
        // Git has already unregistered the checkout. Keep its commits before reporting leftover files.
        if (!detached.head || !(error instanceof Error)) {
          throw error
        }
        return error
      }
    }
    return undefined
  })

  if (!branchName) {
    const result: RemoveWorktreeResult = detached.head
      ? await runKeyedSerializedOperation(branchCleanupQueueByRepo, repoPath, () =>
          withSpan('worktree.remove.detached_head_preserve', () =>
            preserveDetachedHeadAfterWorktreeRemoval(repoPath, worktreePath, detached, options)
          )
        )
      : { branchDeleted: false, branchDeleteOutcome: 'detached' }
    if (cleanupError) {
      await options.onDetachedCleanupError?.(result)
      if (result.warning && !(cleanupError instanceof DOMException)) {
        cleanupError.message += ` ${result.warning}`
      }
      throw cleanupError
    }
    return result
  }
  if (options.deleteBranch === false) {
    return { branchDeleted: false, branchDeleteOutcome: 'skipped' }
  }

  return deleteBranchOfRemovedWorktree(repoPath, branchName, branchHead, options)
}

export class StagedCheckoutMarkerError extends Error {
  constructor(path: string, cause: unknown) {
    super(`the original checkout marker may need recovery at "${path}"`, { cause })
  }
}

// Git needs --force without an index. Use rmdir so even a last-moment file blocks rollback.
async function removeUninitializedCheckout(worktreePath: string, options: RemoveWorktreeOptions) {
  const distro = wslDistroForCommand(worktreePath, options.wslDistro)
  const path =
    distro && worktreePath.startsWith('/') && !worktreePath.startsWith('//')
      ? toWindowsWslUncPath(worktreePath, distro)
      : worktreePath
  const root = await readCheckoutRootState(worktreePath, options)
  if (root.kind !== 'directory' || !root.identity) {
    throw unconfirmedCheckoutAtPathError(path)
  }
  const verifyRoot = async () => {
    const current = await readCheckoutRootState(worktreePath, options)
    if (current.kind !== 'directory' || current.identity !== root.identity) {
      throw differentCheckoutAtPathError(path)
    }
  }
  const staging = await mkdtemp(join(dirname(path), '.orca-rollback-'))
  const marker = join(path, '.git')
  const moved = join(staging, '.git')
  try {
    throwIfSignalAborted(options.signal)
    await verifyRoot()
    await rename(marker, moved)
    try {
      if (
        !options.expectedMarker ||
        (await readCheckoutMarkerIdentity(staging, options)) !== options.expectedMarker
      ) {
        throw unconfirmedCheckoutAtPathError(path)
      }
      await verifyRoot()
      throwIfSignalAborted(options.signal)
      await rmdir(path)
    } catch (error) {
      // Restore exclusively. If another marker arrived, leave the original in staging.
      try {
        await verifyRoot()
        await link(moved, marker)
        await unlink(moved)
      } catch (restoreError) {
        throw new StagedCheckoutMarkerError(moved, restoreError)
      }
      throw error
    }
    await unlink(moved)
  } finally {
    await rmdir(staging).catch(() => {})
  }
}

async function assertWindowsCheckoutMissing(worktreePath: string): Promise<void> {
  if (!(await isWorktreePathMissing(worktreePath))) {
    throw new Error(`Worktree path appeared during deletion: ${worktreePath}. Retry deletion.`)
  }
}

function deleteBranchOfRemovedWorktree(
  repoPath: string,
  branchName: string,
  branchHead: string,
  options: RemoveWorktreeOptions
): Promise<RemoveWorktreeResult> {
  // Time network-capable branch cleanup separately and serialize per repo to avoid ref-lock races.
  return runKeyedSerializedOperation(branchCleanupQueueByRepo, repoPath, () =>
    withSpan('worktree.remove.branch_delete', () =>
      deleteBranchAfterWorktreeRemoval(repoPath, branchName, branchHead, options)
    )
  )
}

/** Unregister a stale worktree entry and clean up the branch only after the caller verifies the checkout is gone. */
export async function finishUnregisteredWorktreeRemoval(
  repoPath: string,
  worktreePath: string,
  branch: { name: string; head: string } | null,
  assertCheckoutGone: () => Promise<void>,
  options: RemoveWorktreeOptions = {}
): Promise<RemoveWorktreeResult> {
  const { writers, options: workerOptions } = trackRemovalWriters(options)
  try {
    await assertCheckoutGone()
    await removeMissingWorktreeRegistration(repoPath, worktreePath, workerOptions).catch(
      (error: unknown) =>
        console.warn(`[git] targeted worktree remove failed for ${worktreePath}`, error)
    )
    return await deleteBranchOfUnregisteredWorktree(repoPath, worktreePath, branch, workerOptions)
  } finally {
    await Promise.all(writers)
  }
}

/** Clean up an unregistered checkout's branch using normal preservation rules, without deleting files. */
export async function deleteBranchOfUnregisteredWorktree(
  repoPath: string,
  worktreePath: string,
  branch: { name: string; head: string } | null,
  options: RemoveWorktreeOptions = {}
): Promise<RemoveWorktreeResult> {
  const { writers, options: workerOptions } = trackRemovalWriters(options)
  try {
    if (!branch?.name) {
      const saved = workerOptions.savedDetachedBranch
      if (saved?.head) {
        const head = await readLiveLocalBranchHead(repoPath, saved.branchName, {
          ...workerOptions,
          timeout: workerOptions.timeout ?? WORKTREE_REMOVAL_REGISTRATION_TIMEOUT_MS
        })
        if (head !== saved.head) {
          return unsavedDetachedHeadResult(
            saved.head,
            'Could not confirm the saved branch after retry'
          )
        }
        return { branchDeleted: false, branchDeleteOutcome: 'detached', preservedBranch: saved }
      }
      return { branchDeleted: false, branchDeleteOutcome: 'detached' }
    }
    if (workerOptions.deleteBranch === false) {
      return { branchDeleted: false, branchDeleteOutcome: 'skipped' }
    }
    if (!(await localBranchExists(repoPath, branch.name, workerOptions))) {
      return { branchDeleted: false, branchDeleteOutcome: 'not-found' }
    }
    return await withRepoRefMaintenancePaused('worktree-remove', () =>
      deleteBranchOfRemovedWorktree(repoPath, branch.name, branch.head, workerOptions)
    )
  } finally {
    await Promise.all(writers)
    invalidateSparseCheckoutState(repoPath, worktreePath)
    bumpWorktreeScanGeneration(repoPath)
  }
}

function trackRemovalWriters(options: RemoveWorktreeOptions): {
  writers: Promise<void>[]
  options: RemoveWorktreeOptions
} {
  const writers: Promise<void>[] = []
  const observe = options.observeChildTermination
  // uv_spawn can block even for async Git; keep native process creation off Electron's UI loop.
  const workerOptions: RemoveWorktreeOptions = {
    ...(process.platform === 'darwin' ? { ...options, spawnOnWorkerThread: true } : options),
    observeChildTermination: (terminated, writes) => {
      observe?.(terminated, writes)
      if (writes) {
        writers.push(terminated)
      }
    }
  }
  return { writers, options: workerOptions }
}

// Git can exit 0 leaving the emptied checkout directory; finish that accepted delete.
async function removeCheckoutLeftByGit(
  worktreePath: string,
  options: RemoveWorktreeOptions,
  expectedRoot?: string
): Promise<void> {
  // WSL-owned checkouts must be removed inside the distro.
  if (options.wslDistro || parseWslPath(worktreePath)) {
    return
  }
  try {
    await lstat(worktreePath)
  } catch (error) {
    if (getErrorCode(error) === 'ENOENT') {
      return
    }
    throw error
  }
  // Git removed the accepted checkout; a different root inode means a recreated folder, while the same inode is a leftover.
  // Defer process inspection until after runUnderWorktreeDeleteLimit releases the deletion slot.
  await removeUnregisteredHostCheckout(worktreePath, options.checkoutDeleteSignal, {
    forbidAnyMarker: true,
    requireMarker: true,
    identifyBlockingProcesses: false,
    checkoutRootId: options.checkoutRootId,
    ...(expectedRoot ? { expectedRoot } : {})
  })
}
