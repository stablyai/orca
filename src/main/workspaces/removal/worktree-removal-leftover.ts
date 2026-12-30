import {
  CheckoutIdentityRefusal,
  differentCheckoutAtPathError,
  unregisteredFolderRefusal
} from '../../../shared/worktree/removal/removal'
import type { LocalProjectWorktreeGitOptions } from '../execution-host/project-runtime-git-options'
import { lstat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  describeNonEmptyLeftoverFailure,
  describeRemovalFailureWithProcesses
} from '../../filesystem/host-tree-removal-failure'
import { resolveLinkedWorktreeAdminDir } from '../../git/worktrees/removal/missing-worktree-registration-removal'
import { tryRemoveEmptyHostDirectory } from '../../git/worktrees/removal/prunable-worktree-registration-removal'
import type { RemoveWorktreeResult } from '../../../shared/worktree/create-types'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import { listVisibleWorktreeGraphSharedStrict } from '../../git/worktrees/catalog/worktree-scan-cache'
import type { GitWorktreeExecOptions } from '../../git/worktrees/worktree-operation-options'
import {
  getErrorCode,
  normalizeLocalBranchRef
} from '../../git/worktrees/worktree-operation-options'
import type { WorktreeRemovalRecord } from './worktree-removal-records'
import type { CheckoutRegistrationAfterTrash } from './worktree-registration-after-trash'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import { CLIENT_REMOVAL_HOME } from './worktree-removal-home-guard'
import { listWorktreesStrict as listUncachedWorktreesStrict } from '../../git/worktrees/catalog/worktree-listing'
import {
  failedWorktreeRemovals,
  persistWorktreeRemovalRecords,
  worktreeCheckoutExists
} from './worktree-removal-table'
import type { LocalWorktreeFilesystemOptions } from './local-worktree-filesystem'
import {
  FinderCleanupIdentityRefusal,
  inspectFinderCleanupRoot
} from '../../filesystem/host-tree-removal'
import { readCheckoutMarkerState } from './worktree-removal-gitdir-identity'
import { waitForWorktreeRemovalAcceptance } from './worktree-removal-settlement'
import {
  assertWorktreeDoesNotContainRegisteredWorktree,
  canSafelyRemoveOrphanedWorktreeDirectory,
  isDangerousWorktreeRemovalPath,
  ORPHANED_WORKTREE_DIRECTORY_MESSAGE
} from './worktree-removal-safety'

export { CheckoutIdentityRefusal, differentCheckoutAtPathError }

const LOCKED_FOLDER_CODES = new Set(['EBUSY', 'EPERM', 'EACCES'])

export function isFinderInspectionFailure(record: WorktreeRemovalRecord, error: unknown): boolean {
  const code = getErrorCode(error)
  return (
    process.platform === 'darwin' &&
    Boolean(record.checkoutRootId) &&
    (code === 'EIO' || code === 'EACCES' || code === 'EPERM')
  )
}

/** Retain proven leftovers and temporary Finder inspection failures. Foreign checkouts never qualify. */
export async function isUnregisteredRemovalLeftover(
  record: WorktreeRemovalRecord
): Promise<boolean> {
  const { repoPath, worktreePath } = record
  try {
    const root = await lstat(worktreePath)
    if (!root.isDirectory()) {
      return record.failure?.finderIdentityRefused === true
    }
    await lstat(join(worktreePath, '.git'))
  } catch (error) {
    return getErrorCode(error) === 'ENOENT' || isFinderInspectionFailure(record, error)
  }
  return canSafelyRemoveOrphanedWorktreeDirectory(worktreePath, repoPath, CLIENT_REMOVAL_HOME)
}

/** A leftover whose `.git` names another admin entry is a different checkout restored at this path. */
export async function assertLeftoverIsRecordedCheckout(
  record: Pick<WorktreeRemovalRecord, 'worktreePath' | 'gitdir'>,
  options: LocalWorktreeFilesystemOptions = {}
): Promise<void> {
  // A record without identity (written before it existed) cannot prove this folder is the one accepted; it stays listed.
  if (!record.gitdir) {
    throw new CheckoutIdentityRefusal(
      `Orca cannot confirm the folder at ${record.worktreePath} is the checkout you deleted, so it left it in place. Remove the folder yourself.`
    )
  }
  const current = await readCheckoutMarkerState(record.worktreePath, options)
  if (current.kind !== 'file' || current.identity !== record.gitdir) {
    throw differentCheckoutAtPathError(record.worktreePath)
  }
}

/** Git may have stripped the marker. Check the saved directory identity when available. */
export async function assertCheckoutNotReplaced(
  record: Pick<WorktreeRemovalRecord, 'worktreePath' | 'gitdir' | 'checkoutRootId'>,
  options: LocalWorktreeFilesystemOptions = {}
): Promise<void> {
  const current = await readCheckoutMarkerState(record.worktreePath, options)
  if (current.kind === 'absent') {
    if (process.platform === 'darwin' && record.checkoutRootId) {
      await inspectFinderCleanupRoot(record.worktreePath, record.checkoutRootId)
    }
    return
  }
  if (!record.gitdir) {
    throw new CheckoutIdentityRefusal(
      `Orca cannot confirm the checkout at ${record.worktreePath} is the one you deleted, so it left it in place. Remove the folder yourself.`
    )
  }
  if (current.kind !== 'file' || current.identity !== record.gitdir) {
    throw differentCheckoutAtPathError(record.worktreePath)
  }
}

export async function registeredRemovalCheckout(
  record: {
    repoPath: string
    worktreePath: string
  },
  options: GitWorktreeExecOptions = {}
): Promise<GitWorktreeInfo | undefined> {
  const worktrees = await listVisibleWorktreeGraphSharedStrict(record.repoPath, {
    ...options,
    keepDistrosStopped: true
  })
  return worktrees.find((worktree) => areWorktreePathsEqual(worktree.path, record.worktreePath))
}

export function recordedAdminPath(worktreePath: string, gitdir: string): string {
  const hash = gitdir.lastIndexOf('#')
  return resolve(worktreePath, hash > 0 ? gitdir.slice(0, hash) : gitdir)
}

export async function assertRetryableRegisteredCheckout(
  record: WorktreeRemovalRecord,
  options: GitWorktreeExecOptions = {}
): Promise<void> {
  const registered = await registeredRemovalCheckout(record, options)
  if (!registered) {
    return
  }
  if (!isRecordedCheckout(registered, record)) {
    throw differentCheckoutAtPathError(record.worktreePath)
  }
  await assertCheckoutNotReplaced(record)
  if (!record.gitdir) {
    return
  }
  const { adminDir } = await resolveLinkedWorktreeAdminDir(
    record.repoPath,
    record.worktreePath,
    options
  )
  if (
    !adminDir ||
    !areWorktreePathsEqual(adminDir, recordedAdminPath(record.worktreePath, record.gitdir))
  ) {
    throw differentCheckoutAtPathError(record.worktreePath)
  }
  if ((await readCheckoutMarkerState(record.worktreePath)).kind === 'absent') {
    await assertUnregisteredCheckoutMarkerAbsent(record, options)
  }
}

export function isRecordedCheckout(
  worktree: GitWorktreeInfo,
  record: WorktreeRemovalRecord
): boolean {
  return (
    normalizeLocalBranchRef(worktree.branch) === record.branch &&
    (!record.head || worktree.head === record.head)
  )
}

/** A leftover folder whose `.git` still names this repo's removed worktree entry, so a retry may delete it. */
export async function isProvenOrphanLeftover(
  repoPath: string,
  worktreePath: string,
  options?: { requireAdminBacklink: true }
): Promise<boolean> {
  // Recorded (retryable) removals are host-only; WSL deletes never run in the background.
  if (isDangerousWorktreeRemovalPath(worktreePath, repoPath, CLIENT_REMOVAL_HOME)) {
    return false
  }
  // Recursive removal would follow a symlinked root into whatever it points at.
  if (!isRealDirectory(await lstat(worktreePath).catch(() => null))) {
    return false
  }
  return canSafelyRemoveOrphanedWorktreeDirectory(
    worktreePath,
    repoPath,
    CLIENT_REMOVAL_HOME,
    undefined,
    options
  )
}

/** lstat-style entry: a symlink never reads as a directory. */
function isRealDirectory(entry: unknown): boolean {
  if (!entry || typeof entry !== 'object') {
    return false
  }
  if ('type' in entry) {
    return entry.type === 'directory'
  }
  return (
    'isDirectory' in entry &&
    typeof entry.isDirectory === 'function' &&
    entry.isDirectory() === true
  )
}

/** Check ownership before removing an empty folder, then refuse new checkouts and remaining files. */
export async function assertUnregisteredCheckoutMarkerAbsent(
  record: Pick<WorktreeRemovalRecord, 'worktreePath' | 'gitdir' | 'checkoutRootId'>,
  options: LocalWorktreeFilesystemOptions & { signal?: AbortSignal } = {}
): Promise<void> {
  let remainsCause: unknown
  const dirState = await tryRemoveEmptyHostDirectory(record.worktreePath, {
    ...options,
    ...(record.checkoutRootId ? { checkoutRootId: record.checkoutRootId } : {}),
    onRemains: (cause) => {
      remainsCause = cause
    }
  })
  if ((await readCheckoutMarkerState(record.worktreePath, options)).kind !== 'absent') {
    throw differentCheckoutAtPathError(record.worktreePath)
  }
  if (record.gitdir && (dirState === 'remains' || dirState === 'not-directory')) {
    // A held or protected folder can be empty; "files remain" would send the user looking for files.
    if (LOCKED_FOLDER_CODES.has(getErrorCode(remainsCause) ?? '')) {
      throw await describeRemovalFailureWithProcesses(
        remainsCause,
        record.worktreePath,
        options.signal
      )
    }
    throw await describeNonEmptyLeftoverFailure(
      record.worktreePath,
      new Error('ENOTEMPTY'),
      options.signal
    )
  }
}

/** Name nested worktrees first; refuse a leftover folder unless its `.git` proves it is this repo's (markerless folders are left untouched on disk). */
export async function assertUnregisteredLeftoverRemovable(
  repoPath: string,
  { worktreePath, checkoutRootId }: WorktreeRemovalRecord,
  registeredWorktrees: readonly Pick<GitWorktreeInfo, 'path'>[]
): Promise<boolean> {
  const exists =
    process.platform === 'darwin' && checkoutRootId
      ? await inspectFinderCleanupRoot(worktreePath, checkoutRootId)
      : await worktreeCheckoutExists(worktreePath)
  if (!exists) {
    return false
  }
  assertWorktreeDoesNotContainRegisteredWorktree(worktreePath, registeredWorktrees)
  const marker = await readCheckoutMarkerState(worktreePath)
  if (marker.kind === 'absent') {
    return false
  }
  if (!(await isProvenOrphanLeftover(repoPath, worktreePath))) {
    throw unregisteredFolderRefusal(worktreePath)
  }
  return true
}

/** Deletion-time check: Git still doesn't register the path or anything inside it, and `.git` still proves it. */
export async function isLeftoverStillRemovable(
  repoPath: string,
  record: WorktreeRemovalRecord,
  localOptions: LocalProjectWorktreeGitOptions,
  signal: AbortSignal
): Promise<boolean> {
  // Worktrees still being created count too: they hold files deletion must not touch.
  const current = await listUncachedWorktreesStrict(repoPath, {
    ...localOptions,
    includeCreatePreparations: true,
    signal
  })
  if (current.some((worktree) => areWorktreePathsEqual(worktree.path, record.worktreePath))) {
    throw differentCheckoutAtPathError(record.worktreePath)
  }
  const removable = await assertUnregisteredLeftoverRemovable(repoPath, record, current)
  if (removable) {
    await assertLeftoverIsRecordedCheckout(record, localOptions)
  }
  return removable
}

/** Registered paths use normal deletion; otherwise retry saved trash or verify any proven leftover before admission. */
export async function retryFailedRemovalUnlessRegistered(
  worktreeId: string,
  worktreePath: string,
  registeredWorktrees: readonly Pick<GitWorktreeInfo, 'path'>[],
  localOptions: LocalProjectWorktreeGitOptions,
  retry: () => Promise<RemoveWorktreeResult> | undefined,
  force?: boolean,
  beforeRetry?: () => Promise<void>
): Promise<boolean> {
  const isRegistered = registeredWorktrees.some((worktree) =>
    areWorktreePathsEqual(worktree.path, worktreePath)
  )
  const failed = failedWorktreeRemovals.get(worktreeId)
  if (
    isRegistered &&
    (!failed ||
      failed.trashPath ||
      !failed.gitdir ||
      (await readCheckoutMarkerState(worktreePath, localOptions)).kind !== 'absent')
  ) {
    return false
  }
  if (!isRegistered && failed && !failed.trashPath) {
    try {
      const leftover = await assertUnregisteredLeftoverRemovable(
        failed.repoPath,
        failed,
        registeredWorktrees
      )
      if (leftover) {
        await assertLeftoverIsRecordedCheckout(failed, localOptions)
        if (!(force ?? failed.force)) {
          throw new Error(ORPHANED_WORKTREE_DIRECTORY_MESSAGE)
        }
      }
    } catch (error) {
      // Only a different checkout invalidates the old intent. Finder replacements stay retryable.
      if (
        failed.gitdir &&
        error instanceof CheckoutIdentityRefusal &&
        !(error instanceof FinderCleanupIdentityRefusal) &&
        failedWorktreeRemovals.delete(worktreeId)
      ) {
        void persistWorktreeRemovalRecords()
      }
      throw error
    }
  }
  // Once a retry is journaled, startup can resume it without the cleanup caller's veto.
  if (failed && beforeRetry) {
    await beforeRetry()
  }
  if (retry() === undefined) {
    return false
  }
  await waitForWorktreeRemovalAcceptance(worktreeId)
  return true
}

/** Package a local removal outcome; a path Git lists, or one it could not rule out, keeps records and suppresses preservedBranch and `removed`. */
export function worktreeRemovalOutcome(
  result: RemoveWorktreeResult | undefined,
  registration: CheckoutRegistrationAfterTrash
): { result: RemoveWorktreeResult; notifyRemoved: boolean } {
  if (registration === 'absent') {
    return { result: result ?? {}, notifyRemoved: true }
  }
  return {
    result: {
      replacementCheckoutAtPath: true,
      ...(registration === 'unknown' && { replacementCheckoutUnconfirmed: true }),
      ...(result?.branchRecovery && {
        branchRecovery: result.branchRecovery,
        warning: result.warning
      })
    },
    notifyRemoved: false
  }
}
