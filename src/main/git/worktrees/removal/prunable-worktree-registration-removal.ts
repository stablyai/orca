import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../shared/concurrency/abort-signal-reason'
import {
  CheckoutIdentityRefusal,
  differentCheckoutAtPathError,
  isLockedWorktreeRemovalError,
  isSubmoduleWorktreeRemovalRefusal
} from '../../../../shared/worktree/removal/removal'
import { errorMessage } from '../../../../shared/errors/error-message'
import {
  inspectFinderCleanupRoot,
  removeHostEmptyDirectory
} from '../../../filesystem/host-tree-removal'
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
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'

const RMDIR_REMAINS_CODES = new Set(['ENOTEMPTY', 'EEXIST', 'EACCES', 'EPERM', 'EBUSY'])

export type EmptyHostDirectoryRemovalResult =
  | 'absent'
  | 'removed'
  | 'not-directory'
  | 'remains'
  | 'skipped'

/** Malformed worktree registrations ending in `.git` must keep their repair/prune refusal. */
export function isGitFileWorktreePath(worktreePath: string): boolean {
  return worktreePath.split(/[\\/]/).at(-1) === '.git'
}

/** Capture host marker presence and root `dev:ino` right before `git worktree remove`. */
export async function captureHostPreGitRemoveState(
  targetPath: string,
  options: GitWorktreeExecOptions = {}
): Promise<{ hadMarker: boolean; expectedRoot?: string }> {
  if (options.wslDistro || parseWslPath(targetPath)) {
    return { hadMarker: false }
  }
  const [hadMarker, expectedRoot] = await Promise.all([
    lstat(join(targetPath, '.git')).then(
      () => true,
      (error: unknown) => {
        const code = getErrorCode(error)
        return code !== 'ENOENT' && code !== 'ENOTDIR'
      }
    ),
    lstat(targetPath, { bigint: true }).then(
      (entry) =>
        entry.isDirectory() &&
        !entry.isSymbolicLink() &&
        entry.dev !== undefined &&
        entry.ino !== undefined
          ? `${entry.dev}:${entry.ino}`
          : undefined,
      () => undefined
    )
  ])
  return expectedRoot ? { hadMarker, expectedRoot } : { hadMarker }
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
    if (isDefinitiveAbsence(error)) {
      return false
    }
    throw error
  }
}

export async function tryRemoveEmptyHostDirectory(
  worktreePath: string,
  options: GitWorktreeExecOptions & { onRemains?: (cause: unknown) => void } = {}
): Promise<EmptyHostDirectoryRemovalResult> {
  throwIfSignalAborted(options.signal)
  if (options.wslDistro || parseWslPath(worktreePath)) {
    return 'skipped'
  }
  const { checkoutRootId } = options
  let entry
  try {
    entry =
      process.platform === 'darwin' && checkoutRootId
        ? await waitForPromiseWithSignal(
            inspectFinderCleanupRoot(worktreePath, checkoutRootId),
            options.signal
          )
        : await waitForPromiseWithSignal(lstat(worktreePath), options.signal)
    if (!entry) {
      return 'absent'
    }
  } catch (error) {
    const code = getErrorCode(error)
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return 'absent'
    }
    throw error
  }
  // Never touch symlinks or non-directories; rmdir only removes an empty real directory.
  if (!entry.isDirectory() || entry.isSymbolicLink()) {
    return 'not-directory'
  }
  throwIfSignalAborted(options.signal)
  try {
    // Await the single non-cancellable rmdir through settlement so cancellation never releases a gate mid-write.
    await removeHostEmptyDirectory(worktreePath)
    return 'removed'
  } catch (error) {
    const code = getErrorCode(error)
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      try {
        const after = await waitForPromiseWithSignal(lstat(worktreePath), options.signal)
        return after.isDirectory() && !after.isSymbolicLink() ? 'remains' : 'not-directory'
      } catch (statError) {
        const statCode = getErrorCode(statError)
        if (statCode === 'ENOENT' || statCode === 'ENOTDIR') {
          return 'absent'
        }
        throw statError
      }
    }
    // Leave any non-empty, replaced, or inaccessible folder untouched on disk; never recursively delete unverified files.
    if (code && RMDIR_REMAINS_CODES.has(code)) {
      options.onRemains?.(error)
      return 'remains'
    }
    throw error
  }
}

export type PrunableWorktreeRemovalOutcome =
  | 'removed'
  | 'unregistered'
  | 'has-marker'
  | 'directory-remains'

/**
 * Unregisters one dead worktree whose `.git` link is gone so `git worktree remove` cannot validate it.
 * Removes an empty directory via `rmdir`, leaves any non-empty/unverified folder untouched on disk,
 * preserves submodule stores unless forced, and atomically removes only this worktree's admin directory.
 */
export async function removePrunableWorktreeRegistration(
  repoPath: string,
  worktreePath: string,
  options: GitWorktreeExecOptions & { force?: boolean; requireDirectoryRemoved?: boolean } = {}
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

  const directoryState = await tryRemoveEmptyHostDirectory(worktreePath, options)
  if (
    options.requireDirectoryRemoved &&
    directoryState !== 'absent' &&
    directoryState !== 'removed'
  ) {
    return 'directory-remains'
  }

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
  const message = errorMessage(error)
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
  requireDirectoryRemoved?: boolean
}): Promise<boolean> {
  const {
    repoPath,
    targetPath,
    originalError,
    options,
    beforeCheckoutDelete,
    requireDirectoryRemoved = false
  } = args
  if (options.signal?.aborted || isGitFileWorktreePath(targetPath)) {
    return false
  }
  try {
    if (await isCheckoutMissingGitLink(targetPath, options)) {
      await beforeCheckoutDelete?.()
      const outcome = await removePrunableWorktreeRegistration(repoPath, targetPath, {
        ...options,
        requireDirectoryRemoved
      })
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
