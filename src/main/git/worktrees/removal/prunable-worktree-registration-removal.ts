import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../shared/concurrency/abort-signal-reason'
import { isMissingGitAdminEntry } from '../../../../shared/git/metadata/git-common-directory'
import {
  CheckoutIdentityRefusal,
  differentCheckoutAtPathError,
  isLockedWorktreeRemovalError,
  isSubmoduleWorktreeRemovalRefusal
} from '../../../../shared/worktree/removal/removal'
import { removeHostEmptyDirectory } from '../../../filesystem/host-tree-removal'
import { parseWslPath } from '../../../wsl/filesystem/unc-path-access'
import {
  isCheckoutMissingGitLink,
  readCheckoutMarkerState
} from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import { getErrorCode, type GitWorktreeExecOptions } from '../worktree-operation-options'
import {
  assertWorktreeAdminHasNoSubmodules,
  assertWorktreeAdminUnlocked,
  resolveLinkedWorktreeAdminDir,
  stageAndDisposeLinkedWorktreeAdminDir,
  verifyRegistrationRemovedFromGit
} from './missing-worktree-registration-removal'

const BENIGN_RMDIR_CODES = new Set([
  'ENOENT',
  'ENOTDIR',
  'ENOTEMPTY',
  'EEXIST',
  'EACCES',
  'EPERM',
  'EBUSY'
])

/** Malformed worktree registrations ending in `.git` must keep their repair/prune refusal. */
export function isGitFileWorktreePath(worktreePath: string): boolean {
  return worktreePath.split(/[\\/]/).at(-1) === '.git'
}

/** True when the linked worktree's admin directory stores initialized submodule repositories. */
export async function hasLinkedWorktreeSubmoduleStore(
  repoPath: string,
  worktreePath: string,
  options: GitWorktreeExecOptions = {}
): Promise<boolean> {
  if (isGitFileWorktreePath(worktreePath)) {
    return false
  }
  const { adminDir } = await resolveLinkedWorktreeAdminDir(repoPath, worktreePath, options)
  if (!adminDir) {
    return false
  }
  try {
    await waitForPromiseWithSignal(lstat(join(adminDir, 'modules')), options.signal)
    return true
  } catch (error) {
    if (isMissingGitAdminEntry(error)) {
      return false
    }
    throw error
  }
}

export async function tryRemoveEmptyHostDirectory(
  worktreePath: string,
  options: GitWorktreeExecOptions = {}
): Promise<void> {
  throwIfSignalAborted(options.signal)
  if (options.wslDistro || parseWslPath(worktreePath)) {
    return
  }
  let entry
  try {
    entry = await waitForPromiseWithSignal(lstat(worktreePath), options.signal)
  } catch (error) {
    const code = getErrorCode(error)
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return
    }
    throw error
  }
  // Never touch symlinks or non-directories; rmdir only removes an empty real directory.
  if (!entry.isDirectory() || entry.isSymbolicLink()) {
    return
  }
  throwIfSignalAborted(options.signal)
  try {
    // Await the single non-cancellable rmdir through settlement so cancellation never releases a gate mid-write.
    await removeHostEmptyDirectory(worktreePath)
  } catch (error) {
    const code = getErrorCode(error)
    // Leave any non-empty, replaced, or inaccessible folder untouched on disk; never recursively delete unverified files.
    if (code && BENIGN_RMDIR_CODES.has(code)) {
      return
    }
    throw error
  }
}

export type PrunableWorktreeRemovalOutcome = 'removed' | 'unregistered' | 'has-marker'

/**
 * Unregisters one dead worktree whose `.git` link is gone so `git worktree remove` cannot validate it.
 * Removes an empty directory via `rmdir`, leaves any non-empty/unverified folder untouched on disk,
 * preserves submodule stores unless forced, and atomically removes only this worktree's admin directory.
 */
export async function removePrunableWorktreeRegistration(
  repoPath: string,
  worktreePath: string,
  options: GitWorktreeExecOptions & { force?: boolean } = {}
): Promise<PrunableWorktreeRemovalOutcome> {
  if (isGitFileWorktreePath(worktreePath)) {
    return 'has-marker'
  }
  const { adminDir, adminOptions } = await resolveLinkedWorktreeAdminDir(
    repoPath,
    worktreePath,
    options
  )
  if (!adminDir) {
    return 'unregistered'
  }
  await assertWorktreeAdminUnlocked(adminDir, options.signal)
  await assertWorktreeAdminHasNoSubmodules(adminDir, options.force === true, options.signal)
  const markerBefore = await waitForPromiseWithSignal(
    readCheckoutMarkerState(worktreePath, options),
    options.signal
  )
  if (markerBefore.kind !== 'absent') {
    return 'has-marker'
  }

  await tryRemoveEmptyHostDirectory(worktreePath, options)

  const assertMarkerStillAbsent = async (): Promise<void> => {
    const markerAfter = await waitForPromiseWithSignal(
      readCheckoutMarkerState(worktreePath, options),
      options.signal
    )
    if (markerAfter.kind !== 'absent') {
      throw new Error(`Worktree path appeared during deletion: ${worktreePath}. Retry deletion.`)
    }
  }
  await stageAndDisposeLinkedWorktreeAdminDir({
    repoPath,
    worktreePath,
    adminDir,
    adminOptions,
    options,
    force: options.force === true,
    verifyBeforeStage: assertMarkerStillAbsent,
    verifyAfterStage: assertMarkerStillAbsent
  })
  await verifyRegistrationRemovedFromGit(repoPath, worktreePath, options)
  return 'removed'
}

export function combineRemovalSignals(
  first?: AbortSignal,
  second?: AbortSignal
): AbortSignal | undefined {
  if (first && second && first !== second) {
    return AbortSignal.any([first, second])
  }
  return second ?? first
}

function shouldRethrowFallbackError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted || error instanceof CheckoutIdentityRefusal) {
    return true
  }
  const message = error instanceof Error ? error.message : String(error)
  return isLockedWorktreeRemovalError(message) || isSubmoduleWorktreeRemovalRefusal(message)
}

/** Handles markerless admissions directly and recovers `git worktree remove` validation failures for dead checkouts. */
export async function removeMarkerlessWorktreeDirectly(
  repoPath: string,
  targetPath: string,
  options: GitWorktreeExecOptions & { force?: boolean }
): Promise<void> {
  const outcome = await removePrunableWorktreeRegistration(repoPath, targetPath, options)
  if (outcome === 'has-marker') {
    throw differentCheckoutAtPathError(targetPath)
  }
  if (outcome === 'unregistered') {
    await tryRemoveEmptyHostDirectory(targetPath, options)
  }
}

export async function tryRecoverMissingGitLinkRemovalError(args: {
  repoPath: string
  targetPath: string
  originalError: unknown
  options: GitWorktreeExecOptions & { force?: boolean }
  beforeCheckoutDelete?: () => Promise<void>
}): Promise<boolean> {
  const { repoPath, targetPath, originalError, options, beforeCheckoutDelete } = args
  if (options.signal?.aborted || isGitFileWorktreePath(targetPath)) {
    return false
  }
  try {
    if (await isCheckoutMissingGitLink(targetPath, options)) {
      await beforeCheckoutDelete?.()
      const outcome = await removePrunableWorktreeRegistration(repoPath, targetPath, options)
      if (outcome === 'removed') {
        return true
      }
      if (outcome === 'has-marker') {
        throw differentCheckoutAtPathError(targetPath)
      }
    }
  } catch (fallbackError) {
    if (shouldRethrowFallbackError(fallbackError, options.signal)) {
      throw fallbackError
    }
    console.warn(
      `[git] dead worktree registration fallback failed for ${targetPath}`,
      fallbackError
    )
  }
  void originalError
  return false
}
