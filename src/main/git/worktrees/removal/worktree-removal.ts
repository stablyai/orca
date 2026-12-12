import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { gitEnvWithoutYesNoPrompt } from '../../command-runner/git-environment/git-no-prompt-env'
import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'
import {
  assertWorktreeUnlockedForRemoval,
  differentCheckoutAtPathError,
  isSubmoduleWorktreeRemovalRefusal
} from '../../../../shared/worktree/removal/removal'
import { enrichGitRemovalBusyError } from '../../../filesystem/host-tree-removal-failure'
import { removeUnregisteredHostCheckout } from '../../../filesystem/host-tree-removal'
import { withSpan } from '../../../observability/tracer'
import { parseWslPath } from '../../../wsl/filesystem/unc-path-access'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { runWithGitReadCacheInvalidation } from '../../source-control/git-read-cache-invalidation'
import { resolveGitDir } from '../../source-control/resolve-git-dir'
import { withGitCatFileBatchPoolSuspended } from '../../source-control/diffs/git-cat-file-batch-pool'
import { deleteBranchAfterWorktreeRemoval, localBranchExists } from './worktree-branch-removal'
import {
  preserveDetachedHeadAfterWorktreeRemoval,
  readDetachedHeadBeforeRemoval
} from './detached-worktree-head-preservation'
import { invalidateWslLinkedWorktreeGitRouting } from '../../command-runner/host-routing/wsl-linked-worktree-git-routing'

import {
  type RemoveWorktreeOptions,
  WORKTREE_REMOVAL_PREFLIGHT_TIMEOUT_MS,
  getErrorCode,
  gitExecOptions,
  normalizeLocalBranchRef
} from '../worktree-operation-options'
import { areWorktreePathsEqual } from '../catalog/worktree-path-comparison'
import { withRepoRefMaintenancePaused } from '../../refs/maintenance/local-repo-ref-maintenance'
import { bumpWorktreeScanGeneration, listWorktreeGraph } from '../catalog/worktree-scan-cache'
import { invalidateSparseCheckoutState } from '../sparse-checkout/worktree-sparse-checkout-cache'
import { runUnderWorktreeDeleteLimit } from './worktree-delete-limit'
import { removeWindowsCheckout, usesNativeWindowsRemoval } from './windows-worktree-removal'
import { listWorktreesStrict } from '../catalog/worktree-listing'
import { isWorktreePathMissing } from '../../../workspaces/removal/worktree-removal-safety'
import { readCheckoutMarkerState } from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import { runKeyedSerializedOperation } from '../../../../shared/concurrency/keyed-serialized-operations'
import { removeMissingWorktreeRegistration } from './missing-worktree-registration-removal'
import { readGitlinkPaths } from './worktree-removal-preflight'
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
  let detachedHead = branchName || options.forceBranchDelete ? '' : branchHead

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
  const args = ['worktree', 'remove']
  if (force) {
    args.push('--force')
  }
  args.push(worktreePath)
  const listedPath =
    removedWorktree && 'path' in removedWorktree && typeof removedWorktree.path === 'string'
      ? removedWorktree.path
      : undefined
  const targetPath = listedPath ?? worktreePath
  const combinedSignal = combineRemovalSignals(options.signal, options.checkoutDeleteSignal)
  const cleanupOptions = combinedSignal
    ? { ...options, signal: combinedSignal, force }
    : { ...options, force }

  await runUnderWorktreeDeleteLimit(async () => {
    // Inside the slot: a checkout swapped in while this request queued must still be refused.
    await options.beforeCheckoutDelete?.()
    // Markerless admissions never invoke Git or native recursive deletion so a restored checkout cannot be deleted.
    if (options.forbidAnyMarker && !isGitFileWorktreePath(targetPath)) {
      await removeMarkerlessWorktreeDirectly(repoPath, targetPath, cleanupOptions)
      return
    }
    detachedHead = await readDetachedHeadBeforeRemoval(targetPath, detachedHead, options)
    if (usesNativeWindowsRemoval(worktreePath, options)) {
      await removeWindowsCheckout(repoPath, worktreePath, force, {
        ...options,
        knownRemovedWorktree: removedWorktree
      })
      // Release only this administrative entry, and never override a newly acquired Git lock.
      if (
        (await listWorktreesStrict(repoPath, options)).some((row) =>
          areWorktreePathsEqual(row.path, worktreePath)
        )
      ) {
        await assertWindowsCheckoutMissing(worktreePath)
        await removeMissingWorktreeRegistration(repoPath, worktreePath, { ...options, force })
      }
    } else {
      const { hadMarker, expectedRoot } = await captureHostPreGitRemoveState(targetPath, options)
      try {
        await gitExecFileAsync(args, execOptions)
      } catch (error) {
        const retried =
          !force &&
          (await retryCleanSubmoduleWorktreeRemove(
            error,
            targetPath,
            worktreePath,
            repoPath,
            options,
            execOptions
          ))
        if (!retried) {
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
            return
          }
          throw error
        }
      }
      await removeCheckoutLeftByGit(worktreePath, options, expectedRoot)
    }
  })

  if (!branchName) {
    return detachedHead
      ? runKeyedSerializedOperation(branchCleanupQueueByRepo, repoPath, () =>
          withSpan('worktree.remove.detached_head_preserve', () =>
            preserveDetachedHeadAfterWorktreeRemoval(repoPath, worktreePath, detachedHead, options)
          )
        )
      : { branchDeleted: false, branchDeleteOutcome: 'detached' }
  }
  if (options.deleteBranch === false) {
    return { branchDeleted: false, branchDeleteOutcome: 'skipped' }
  }

  return deleteBranchOfRemovedWorktree(repoPath, branchName, branchHead, options)
}

/** Git refuses submodule worktrees even when clean, force included; re-verify clean and that no submodule history lives only in the private store, then deinit and force-remove. */
async function retryCleanSubmoduleWorktreeRemove(
  error: unknown,
  targetPath: string,
  worktreePath: string,
  repoPath: string,
  options: RemoveWorktreeOptions,
  execOptions: Parameters<typeof gitExecFileAsync>[1]
): Promise<boolean> {
  const message = error instanceof Error ? error.message : String(error)
  if (!isSubmoduleWorktreeRemovalRefusal(message)) {
    return false
  }
  // Gate probes fail closed; deinit/force errors propagate so a partial retry never reads as the original refusal.
  const status = await gitExecFileAsync(
    [
      '-c',
      'core.quotePath=false',
      'status',
      '--porcelain',
      '--untracked-files=all',
      '--ignore-submodules=none'
    ],
    { ...execOptions, cwd: targetPath }
  ).catch(() => null)
  if (!status || status.stdout.trim()) {
    return false
  }
  if (
    !(await submoduleTipsReachableElsewhere(targetPath, repoPath, options, execOptions).catch(
      () => false
    ))
  ) {
    return false
  }
  await gitExecFileAsync(['submodule', 'deinit', '--all'], { ...execOptions, cwd: targetPath })
  await gitExecFileAsync(['worktree', 'remove', '--force', worktreePath], execOptions)
  return true
}

/** A linked worktree's submodule git dir is private and force-remove deletes it; every ref tip must live elsewhere first. */
async function submoduleTipsReachableElsewhere(
  targetPath: string,
  repoPath: string,
  options: RemoveWorktreeOptions,
  execOptions: Parameters<typeof gitExecFileAsync>[1]
): Promise<boolean> {
  const gitlinks = await readGitlinkPaths({
    ...execOptions,
    cwd: targetPath,
    timeout: execOptions.timeout ?? WORKTREE_REMOVAL_PREFLIGHT_TIMEOUT_MS
  })
  for (const gitlink of gitlinks) {
    const subPath = join(targetPath, gitlink)
    if (await isWorktreePathMissing(join(subPath, '.git'))) {
      continue
    }
    const tips = await submoduleRefTips(subPath, execOptions)
    if (tips.size === 0) {
      continue
    }
    const mainStore = await mainSubmoduleStore(subPath, options).catch(() => null)
    for (const tip of tips) {
      if (!(await isReachableOutsidePrivateStore(subPath, repoPath, mainStore, tip, execOptions))) {
        return false
      }
    }
  }
  return true
}

async function submoduleRefTips(
  subPath: string,
  execOptions: Parameters<typeof gitExecFileAsync>[1]
): Promise<ReadonlySet<string>> {
  const { stdout } = await gitExecFileAsync(['for-each-ref', '--format=%(objectname)'], {
    ...execOptions,
    cwd: subPath
  })
  const tips = new Set(stdout.split('\n').map((line) => line.trim()).filter(Boolean))
  const head = await gitExecFileAsync(['rev-parse', 'HEAD'], {
    ...execOptions,
    cwd: subPath
  }).catch(() => null)
  if (head?.stdout.trim()) {
    tips.add(head.stdout.trim())
  }
  return tips
}

/** The shared modules store for a linked worktree's private submodule git dir; null when it is the store itself. */
async function mainSubmoduleStore(
  subPath: string,
  options: RemoveWorktreeOptions
): Promise<string | null> {
  const privateStore = await resolveGitDir(subPath, options)
  const segments = privateStore.split(/[\\/]+/).filter(Boolean)
  const modulesIndex = segments.lastIndexOf('modules')
  if (modulesIndex !== segments.length - 2) {
    return null
  }
  const derived = [...segments.slice(0, modulesIndex + 1), segments[segments.length - 1]].join('/')
  const normalized = privateStore.replaceAll('\\', '/')
  if (derived === normalized || derived === `/${normalized}`) {
    return null
  }
  return normalized.startsWith('/') ? `/${derived}` : derived
}

async function isReachableOutsidePrivateStore(
  subPath: string,
  repoPath: string,
  mainStore: string | null,
  tip: string,
  execOptions: Parameters<typeof gitExecFileAsync>[1]
): Promise<boolean> {
  const remote = await gitExecFileAsync(['branch', '-r', '--contains', tip], {
    ...execOptions,
    cwd: subPath
  }).catch(() => null)
  if (remote?.stdout.trim()) {
    return true
  }
  if (!mainStore) {
    return false
  }
  const main = await gitExecFileAsync(
    ['--git-dir', mainStore, 'for-each-ref', '--format=%(refname)', '--contains', tip],
    { ...execOptions, cwd: repoPath }
  ).catch(() => null)
  return Boolean(main?.stdout.trim())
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
    ...(expectedRoot ? { expectedRoot } : {})
  })
}
