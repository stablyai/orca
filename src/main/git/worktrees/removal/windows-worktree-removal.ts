import { throwIfSignalAborted } from '#shared/concurrency/abort-signal-reason'
import { join, resolve } from 'node:path'
import { lstat, lstatBigInt, readdir } from '../../../filesystem/asar-transparent-fs'
import { readCheckoutMarkerFile } from '../../../filesystem/checkout-marker-file'
import { removeHostCheckout } from '../../../filesystem/host-tree-removal'
import { parseWslPath } from '../../../wsl/filesystem/unc-path-access'
import { CLIENT_REMOVAL_HOME } from '../../../workspaces/removal/worktree-removal-home-guard'
import {
  assertWorktreeUnlockedForRemoval,
  differentCheckoutAtPathError,
  unregisteredFolderRefusal
} from '#shared/worktree/removal/removal'
import { readCheckoutMarkerState } from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import {
  assertWorktreeDoesNotContainRegisteredWorktree,
  canSafelyRemoveOrphanedWorktreeDirectory,
  findRegisteredDeletableWorktree,
  isDangerousWorktreeRemovalPath,
  ORPHANED_WORKTREE_DIRECTORY_MESSAGE
} from '../../../workspaces/removal/worktree-removal-safety'
import { listWorktreeGraphSharedStrict } from '../catalog/worktree-scan-cache'
import {
  assertRemovableSubmodules,
  assertWorktreeCleanForRemoval,
  mayMissSubmoduleCheckout
} from './worktree-removal-preflight'
import {
  FORCED_HALF_DELETE_NOTE,
  NOT_RESTORED_NOTE,
  restoreHalfDeletedCheckout
} from './half-deleted-checkout-restore'
import { getErrorCode, type RemoveWorktreeOptions } from '../worktree-operation-options'

// Each further pass deletes and puts back the whole checkout, which is slow in a large repository.
const HALF_DELETE_RETRY_BUDGET_MS = 30_000

export function usesNativeWindowsRemoval(path: string, options: { wslDistro?: string }): boolean {
  return process.platform === 'win32' && !options.wslDistro && !parseWslPath(path)
}

export async function nativeWindowsMarkerMissing(
  path: string,
  options: { wslDistro?: string }
): Promise<boolean> {
  if (!usesNativeWindowsRemoval(path, options)) {
    return false
  }
  try {
    await lstat(join(path, '.git'))
    return false
  } catch (error) {
    if (getErrorCode(error) === 'ENOENT') {
      return true
    }
    throw error
  }
}

/**
 * Called inside the destructive slot, after teardown; every pass rederives authority from Git/disk.
 * Returns whether the registration may go with its submodule repositories: forced, or checked for unpushed work.
 */
export async function removeWindowsCheckout(
  repo: string,
  root: string,
  force: boolean,
  options: RemoveWorktreeOptions
): Promise<boolean> {
  let submodulesChecked = force
  let pinnedMarker = options.expectedMarker
  let forbidMarker = options.forbidAnyMarker ?? false
  let halfDeletedNote = ''
  let retryDeadline: number | undefined
  await removeHostCheckout(
    root,
    async (checkClean) => {
      if (pinnedMarker === undefined && !forbidMarker) {
        const initial = await readCheckoutMarkerState(root, options)
        if (initial.kind === 'file') {
          pinnedMarker = initial.identity
        } else if (initial.kind === 'other') {
          throw differentCheckoutAtPathError(root)
        }
      }
      const authorized = await authorizeWindowsCheckout(
        repo,
        root,
        force,
        {
          ...options,
          ...(pinnedMarker !== undefined ? { expectedMarker: pinnedMarker } : {}),
          ...(forbidMarker ? { forbidAnyMarker: true } : {})
        },
        false,
        checkClean
      )
      submodulesChecked ||= checkClean && authorized
      if (authorized && !checkClean) {
        // This pass deleted every file, so the note of an earlier one no longer holds.
        halfDeletedNote = ''
      }
      return authorized
    },
    options.checkoutDeleteSignal,
    async (): Promise<boolean> => {
      if (forbidMarker) {
        if (!(await nativeWindowsMarkerMissing(root, options))) {
          throw differentCheckoutAtPathError(root)
        }
        return false
      }
      if (pinnedMarker !== undefined) {
        const current = await readCheckoutMarkerState(root, options)
        throwIfSignalAborted(options.checkoutDeleteSignal)
        if (current.kind === 'absent') {
          return false
        }
        if (current.kind !== 'file' || current.identity !== pinnedMarker) {
          throw differentCheckoutAtPathError(root)
        }
        return true
      }
      const markerMissing = await nativeWindowsMarkerMissing(root, options)
      throwIfSignalAborted(options.checkoutDeleteSignal)
      return !markerMissing
    },
    undefined,
    async () => {
      if (force) {
        halfDeletedNote = FORCED_HALF_DELETE_NOTE
        return false
      }
      const { restored: parentRestored, note } = await restoreHalfDeletedCheckout(
        root,
        pinnedMarker,
        options
      )
      // Only the parent's files are put back, so a submodule can still miss some.
      const submodules = parentRestored ? await readHalfDeletedSubmodules(root, options) : null
      halfDeletedNote = submodules?.complete ? note : NOT_RESTORED_NOTE
      retryDeadline ??= performance.now() + HALF_DELETE_RETRY_BUDGET_MS
      // The next pass checks for changes again, and would take a file that is still missing for the user's own change.
      return !submodules?.removable || performance.now() >= retryDeadline
    }
  ).catch((error: unknown) => {
    if (halfDeletedNote && error instanceof Error && !options.checkoutDeleteSignal?.aborted) {
      error.message += ` ${halfDeletedNote}`
    }
    throw error
  })
  return submodulesChecked
}

/** A submodule deleted whole looks uninitialized: the next pass may delete on, but its files are not back. */
async function readHalfDeletedSubmodules(
  root: string,
  options: RemoveWorktreeOptions
): Promise<{ removable: boolean; complete: boolean }> {
  const gitOptions = { ...options, signal: options.checkoutDeleteSignal ?? options.signal }
  try {
    const adminDirectory = await readCheckoutAdminDirectory(root)
    await assertRemovableSubmodules(root, true, gitOptions, adminDirectory)
    return {
      removable: true,
      complete: !(await mayMissSubmoduleCheckout(root, gitOptions, adminDirectory))
    }
  } catch (error) {
    console.warn(`[git] submodules of the half-deleted worktree ${root} are not intact`, error)
    return { removable: false, complete: false }
  }
}

async function readCheckoutAdminDirectory(root: string): Promise<string> {
  const marker = join(root, '.git')
  const pointer = await readCheckoutMarkerFile(marker, await lstatBigInt(marker))
  // Match the orphan proof’s rejection of Unicode padding.
  if (pointer.kind !== 'file' || pointer.gitdir !== pointer.gitdir.trim()) {
    throw differentCheckoutAtPathError(root)
  }
  return resolve(root, pointer.gitdir)
}

/** Share ordinary refusal before either entrypoint publishes a retry or tears down resources. */
export async function authorizeUnregisteredWindowsRemoval(
  registered: boolean,
  repo: string,
  root: string,
  force: boolean,
  options: RemoveWorktreeOptions,
  hasPersistedMetadata = false
): Promise<void> {
  if (!registered && usesNativeWindowsRemoval(root, options)) {
    // Metadata-backed markerless folders use metadata-only + empty-rmdir cleanup without deleting files.
    if (hasPersistedMetadata && (await readCheckoutMarkerState(root, options)).kind === 'absent') {
      return
    }
    await authorizeWindowsCheckout(
      repo,
      root,
      force,
      { ...options, knownRemovedWorktree: null },
      true
    )
  }
}

/** Read-only eligibility before teardown; destructive admission always repeats it after waits. */
export async function authorizeWindowsCheckout(
  repo: string,
  root: string,
  force: boolean,
  options: RemoveWorktreeOptions & Parameters<typeof assertWorktreeCleanForRemoval>[2],
  beforeTeardown = false,
  checkClean = true
): Promise<boolean> {
  const signal =
    options.signal &&
    options.checkoutDeleteSignal &&
    options.signal !== options.checkoutDeleteSignal
      ? AbortSignal.any([options.signal, options.checkoutDeleteSignal])
      : (options.checkoutDeleteSignal ?? options.signal)
  options = { ...options, signal, checkoutDeleteSignal: signal }
  const checkStopped = () => throwIfSignalAborted(signal)
  checkStopped()
  try {
    return await authorizeWindowsCheckoutReads(
      repo,
      root,
      force,
      options,
      beforeTeardown,
      checkClean
    )
  } catch (error) {
    checkStopped()
    throw error
  }
}

async function authorizeWindowsCheckoutReads(
  repo: string,
  root: string,
  force: boolean,
  options: RemoveWorktreeOptions & Parameters<typeof assertWorktreeCleanForRemoval>[2],
  beforeTeardown: boolean,
  checkClean: boolean
): Promise<boolean> {
  const checkStopped = () => throwIfSignalAborted(options.signal)
  checkStopped()
  const worktrees = await listWorktreeGraphSharedStrict(repo, options)
  checkStopped()
  const current = findRegisteredDeletableWorktree(repo, root, worktrees, CLIENT_REMOVAL_HOME)
  if (isDangerousWorktreeRemovalPath(root, repo, CLIENT_REMOVAL_HOME)) {
    throw new Error(`Refusing to delete protected worktree path: ${root}`)
  }
  // The unregistered route needs the same fresh nested-worktree refusal.
  if (!current) {
    assertWorktreeDoesNotContainRegisteredWorktree(root, worktrees)
  }
  assertWorktreeUnlockedForRemoval(current ?? undefined)
  const expected = options.knownRemovedWorktree
  if (
    current &&
    (expected === null ||
      (expected &&
        (current.branch !== expected.branch || (expected.head && current.head !== expected.head))))
  ) {
    throw new Error(
      `A different checkout is now at ${root}; Orca left it in place. Delete it again to remove it.`
    )
  }
  let entry
  try {
    entry = await lstat(root)
    checkStopped()
  } catch (error) {
    checkStopped()
    if (getErrorCode(error) === 'ENOENT') {
      return false
    }
    throw error
  }
  if (!entry.isDirectory() || entry.isSymbolicLink()) {
    throw new Error(`Refusing to delete unregistered worktree path: ${root}`)
  }
  const markerMissing = await nativeWindowsMarkerMissing(root, options)
  checkStopped()
  if (markerMissing) {
    // Reject only; an empty observation never authorizes recursive deletion after teardown.
    if (beforeTeardown) {
      const names = await readdir(root)
      checkStopped()
      if (names.length > 0) {
        throw unregisteredFolderRefusal(root)
      }
    }
    return false
  }
  const verifyPinnedMarker = async (): Promise<boolean> => {
    if (options.forbidAnyMarker) {
      if (!(await nativeWindowsMarkerMissing(root, options))) {
        throw differentCheckoutAtPathError(root)
      }
      return false
    }
    if (options.expectedMarker !== undefined) {
      const markerState = await readCheckoutMarkerState(root, options)
      checkStopped()
      if (markerState.kind === 'absent') {
        if (beforeTeardown) {
          const names = await readdir(root)
          checkStopped()
          if (names.length > 0) {
            throw unregisteredFolderRefusal(root)
          }
        }
        return false
      }
      if (markerState.kind !== 'file' || markerState.identity !== options.expectedMarker) {
        throw differentCheckoutAtPathError(root)
      }
    }
    return true
  }
  if (!(await verifyPinnedMarker())) {
    return false
  }
  const safe = await canSafelyRemoveOrphanedWorktreeDirectory(root, repo, CLIENT_REMOVAL_HOME)
  checkStopped()
  if (!safe) {
    throw new Error(`Refusing to delete unregistered worktree path: ${root}`)
  }
  if (!current && !force) {
    throw new Error(ORPHANED_WORKTREE_DIRECTORY_MESSAGE)
  }
  const admin = await readCheckoutAdminDirectory(root)
  checkStopped()
  try {
    await lstat(join(admin, 'locked'))
    checkStopped()
    throw new Error('Cannot remove a locked worktree. Unlock it before deleting.')
  } catch (error) {
    checkStopped()
    if (getErrorCode(error) !== 'ENOENT') {
      throw error
    }
  }
  if (checkClean && (!force || (beforeTeardown && current && !options.discardSubmoduleWork))) {
    await assertWorktreeCleanForRemoval(root, force, options, admin)
    checkStopped()
    return authorizeWindowsCheckoutReads(repo, root, force, options, beforeTeardown, false)
  }
  if (!(await verifyPinnedMarker())) {
    return false
  }
  checkStopped()
  return true
}
