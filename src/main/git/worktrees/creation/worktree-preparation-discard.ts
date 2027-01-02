import {
  bumpPreparationWorktreeScanGeneration,
  bumpWorktreeScanGeneration
} from '../catalog/worktree-scan-cache'
import { runWithGitReadCacheInvalidation } from '../../source-control/git-read-cache-invalidation'
import { lstat, readFile, realpath, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { parseGitdirMarkerPayload } from '#shared/git/metadata/gitdir-marker-payload'
import { canonicalWorktreePath } from '../catalog/worktree-path-comparison'
import {
  GUEST_ROOTED_PATH,
  resolveGitMetadataPath,
  resolveWorktreeHostPath
} from '#shared/git/metadata/git-metadata-path'
import { findLinkedWorktreeGitDirectory } from '#shared/git/worktrees/git-worktree-admin'
import { toHostFilesystemPath } from '../../../filesystem/host-tree-removal'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { getGitCurrentBranchName } from '#shared/git/refs/git-current-branch'
import {
  getErrorCode,
  gitExecOptions,
  resolveWorktreeAddTimeoutMs,
  WORKTREE_REMOVAL_REGISTRATION_TIMEOUT_MS,
  type GitExecOptionsForWorktree,
  type GitWorktreeExecOptions
} from '../worktree-operation-options'
import {
  matchesRecordedPreparationCheckoutIdentity,
  verifyOriginalPreparationDirectory,
  verifyWorktreePreparationLock,
  verifyWorktreePreparationLockAtPath,
  WorktreePreparationLockOwnershipError
} from './worktree-preparation-lock'
import { readGitAdminFile } from '#shared/git/metadata/git-common-directory'
import { stripWin32LongPathPrefix } from '#shared/file-access/windows-path-access'
import { toLinuxPath } from '#shared/file-access/wsl-paths'
import { invalidateWslLinkedWorktreeGitRouting } from '../../command-runner/host-routing/wsl-linked-worktree-git-routing'
import { unlinkPreparationOwnershipMarker } from './worktree-preparation-ownership-marker'
import { runUnderWorktreeDeleteLimit } from '../removal/worktree-delete-limit'

export function gitCleanupOptions(
  cwd: string,
  options: GitWorktreeExecOptions
): GitExecOptionsForWorktree {
  return gitExecOptions(cwd, { ...options, signal: undefined })
}

async function preparationPathAbsent(
  path: string,
  options: GitWorktreeExecOptions = {}
): Promise<boolean> {
  const hostPath = resolveWorktreeHostPath(path, options)
  if (!hostPath) {
    throw new Error('Cannot resolve the prepared checkout path.')
  }
  return lstat(toHostFilesystemPath(hostPath)).then(
    () => false,
    (error: unknown) => {
      if (getErrorCode(error) === 'ENOENT') {
        return true
      }
      throw error
    }
  )
}

/** Git refuses to remove a checkout without its gitlink; restore one naming its verified admin dir. */
async function restoreMissingGitlink(
  checkoutPath: string,
  gitDir: string,
  signal: AbortSignal
): Promise<void> {
  const checkout = toHostFilesystemPath(checkoutPath)
  // Git's removal follows a symlinked checkout path and would empty its target.
  if (!(await waitForPromiseWithSignal(lstat(checkout), signal)).isDirectory()) {
    throw new Error('The prepared checkout is not a directory.')
  }
  const backlink = await readGitAdminFile(toHostFilesystemPath(join(gitDir, 'gitdir')), signal)
  const adminDir = stripWin32LongPathPrefix(gitDir)
  // Match the Git that created the worktree: only WSL Git writes a guest-rooted /x backlink.
  const pointer =
    process.platform === 'win32' && GUEST_ROOTED_PATH.test(backlink ?? '')
      ? toLinuxPath(adminDir)
      : adminDir
  await waitForPromiseWithSignal(
    writeFile(join(checkout, '.git'), `gitdir: ${pointer}\n`, { flag: 'wx' }),
    signal
  )
}

async function verifyDiscardPreparationOwner(
  repoPath: string,
  worktreePath: string,
  expectedLockReason: string,
  options: GitExecOptionsForWorktree,
  originalLockPath?: string | null
): Promise<string | null> {
  try {
    const gitDir = dirname(
      await verifyWorktreePreparationLock(worktreePath, expectedLockReason, options)
    )
    if (originalLockPath) {
      await verifyOriginalPreparationDirectory(gitDir, originalLockPath)
    }
    await verifyWorktreePreparationLockAtPath(
      join(gitDir, 'locked'),
      expectedLockReason,
      options.signal
    )
    return gitDir
  } catch (error) {
    const hostPath = resolveWorktreeHostPath(worktreePath, options)
    const hostRepo = resolveWorktreeHostPath(repoPath, options)
    if (!hostPath || !hostRepo) {
      throw error
    }
    const signal = AbortSignal.timeout(options.timeout ?? WORKTREE_REMOVAL_REGISTRATION_TIMEOUT_MS)
    const absent = (path: string): Promise<boolean> =>
      waitForPromiseWithSignal(preparationPathAbsent(path), signal)
    const checkoutAbsent = await absent(hostPath)
    if (!checkoutAbsent && !(await absent(join(hostPath, '.git')))) {
      throw error
    }
    const gitDir = await findLinkedWorktreeGitDirectory(hostRepo, hostPath, { ...options, signal })
    if (!gitDir) {
      if (!checkoutAbsent) {
        throw error
      }
      if (
        originalLockPath === null ||
        (originalLockPath && (await preparationPathAbsent(dirname(originalLockPath))))
      ) {
        return null
      }
      throw new WorktreePreparationLockOwnershipError(error)
    }
    if (originalLockPath) {
      await verifyOriginalPreparationDirectory(gitDir, originalLockPath)
    }
    const lockPath = toHostFilesystemPath(join(gitDir, 'locked'))
    const marker = await waitForPromiseWithSignal(lstat(lockPath), signal).catch(
      (failure: unknown) => {
        throw new WorktreePreparationLockOwnershipError(failure)
      }
    )
    if (!marker.isFile()) {
      throw new WorktreePreparationLockOwnershipError()
    }
    await waitForPromiseWithSignal(
      verifyWorktreePreparationLockAtPath(lockPath, expectedLockReason, signal),
      signal
    )
    if (!checkoutAbsent) {
      if (!(await matchesRecordedPreparationCheckoutIdentity(gitDir, hostPath, signal))) {
        throw new WorktreePreparationLockOwnershipError(error, true)
      }
      await restoreMissingGitlink(hostPath, gitDir, signal)
    }
    return gitDir
  }
}

export type PreparationRemovalOutcome = 'removed' | 'skipped' | 'ownership-lost' | 'revoked'

type PreparationLocation = 'hidden' | 'target' | 'removed' | 'ownership-lost' | 'unknown'

/** Both pointers and the original marker must agree before failed finalization can remove a path. */
export async function reconcilePreparationLocation(
  lockPath: string,
  hiddenPath: string,
  targetPath: string,
  lockReason: string,
  options: GitWorktreeExecOptions
): Promise<PreparationLocation> {
  const gitDir = dirname(lockPath)
  const signal = AbortSignal.timeout(options.timeout ?? WORKTREE_REMOVAL_REGISTRATION_TIMEOUT_MS)
  const read = <T>(work: Promise<T>): Promise<T> => waitForPromiseWithSignal(work, signal)
  try {
    const [hiddenAbsent, targetAbsent, adminAbsent] = await read(
      Promise.all([
        preparationPathAbsent(hiddenPath, options),
        preparationPathAbsent(targetPath, options),
        preparationPathAbsent(gitDir)
      ])
    )
    if (hiddenAbsent && targetAbsent && adminAbsent) {
      return 'removed'
    }
    if (adminAbsent) {
      return 'unknown'
    }
    await read(verifyWorktreePreparationLockAtPath(lockPath, lockReason, signal))
    const backlink = await read(readFile(join(gitDir, 'gitdir'), 'utf8'))
    const gitFile = resolveGitMetadataPath(gitDir, backlink, options)
    if (!gitFile) {
      return 'unknown'
    }
    const path = dirname(gitFile)
    const key = async (value: string): Promise<string> =>
      canonicalWorktreePath(await read(realpath(toHostFilesystemPath(value))).catch(() => value))
    const hidden = resolveWorktreeHostPath(hiddenPath, options)
    const target = resolveWorktreeHostPath(targetPath, options)
    const location =
      hidden && (await key(path)) === (await key(hidden))
        ? 'hidden'
        : target && (await key(path)) === (await key(target))
          ? 'target'
          : undefined
    if (!location || (await key(gitFile)) !== (await key(join(path, '.git')))) {
      return 'unknown'
    }
    const pointer = await read(readFile(toHostFilesystemPath(gitFile), 'utf8'))
    const marker = parseGitdirMarkerPayload(pointer)
    const pointedAdmin = marker && resolveGitMetadataPath(path, marker, options)
    if (!pointedAdmin || (await key(pointedAdmin)) !== (await key(gitDir))) {
      return 'unknown'
    }
    await read(verifyWorktreePreparationLockAtPath(lockPath, lockReason, signal))
    return location
  } catch (error) {
    return error instanceof WorktreePreparationLockOwnershipError && error.replaced
      ? 'ownership-lost'
      : 'unknown'
  }
}

export async function performDiscardPreparedWorktree(
  repoPath: string,
  worktreePath: string,
  options: GitWorktreeExecOptions,
  expectedLockReason?: string,
  originalLockPath?: string | null
): Promise<PreparationRemovalOutcome> {
  const writers: Promise<void>[] = []
  const cleanupGitOptions = {
    ...gitCleanupOptions(repoPath, options),
    timeout: options.timeout ?? WORKTREE_REMOVAL_REGISTRATION_TIMEOUT_MS,
    observeChildTermination: (terminated: Promise<void>, writes: boolean) => {
      options.observeChildTermination?.(terminated, writes)
      if (writes) {
        writers.push(terminated)
      }
    }
  }
  try {
    let gitDir: string | null = null
    if (expectedLockReason !== undefined) {
      gitDir = await verifyDiscardPreparationOwner(
        repoPath,
        worktreePath,
        expectedLockReason,
        cleanupGitOptions,
        originalLockPath
      )
      if (gitDir === null) {
        await unlinkPreparationOwnershipMarker(worktreePath, expectedLockReason, options)
        return 'removed'
      }
    }
    if (cleanupGitOptions.canStart?.() === false) {
      return 'skipped'
    }
    await gitExecFileAsync(
      [
        'worktree',
        'remove',
        '--force',
        ...(expectedLockReason === undefined ? [] : ['--force']),
        worktreePath
      ],
      {
        ...cleanupGitOptions,
        timeout: options.timeout ?? resolveWorktreeAddTimeoutMs(),
        admissionExempt: true
      }
    )
    await Promise.allSettled(writers)
    if (
      !(await preparationPathAbsent(worktreePath, options)) ||
      (gitDir && !(await preparationPathAbsent(gitDir)))
    ) {
      throw new Error('The prepared checkout or its registration remains after removal.')
    }
    await unlinkPreparationOwnershipMarker(worktreePath, expectedLockReason, options)
    return 'removed'
  } finally {
    invalidateWslLinkedWorktreeGitRouting(worktreePath)
  }
}

export async function removeFailedFinalization(
  repoPath: string,
  cleanupPath: string,
  branch: string,
  moved: boolean,
  options: GitWorktreeExecOptions,
  expectedLockReason?: string,
  originalLockPath?: string
): Promise<boolean> {
  let branchAttached = false
  if (moved) {
    branchAttached =
      (await getGitCurrentBranchName((args) =>
        gitExecFileAsync(args, gitCleanupOptions(cleanupPath, options))
      )) === branch
  }
  const removed = await performDiscardPreparedWorktree(
    repoPath,
    cleanupPath,
    options,
    expectedLockReason,
    originalLockPath
  ).then(
    (outcome) => outcome === 'removed',
    () => false
  )
  if (!removed) {
    return false
  }
  if (branchAttached) {
    await gitExecFileAsync(
      ['branch', '-D', '--', branch],
      gitCleanupOptions(repoPath, options)
    ).catch(() => {})
  }
  return true
}

// One prepared removal at a time leaves a delete slot free for the user's own deletes.
const preparedDiscardQueues = new Map<string, Promise<void>>()

export async function discardPreparedWorktree(
  repoPath: string,
  worktreePath: string,
  options: GitWorktreeExecOptions = {},
  expectedLockReason?: string,
  originalLockPath?: string | null
): Promise<PreparationRemovalOutcome> {
  try {
    return await runWithGitReadCacheInvalidation(() =>
      runKeyedSerializedOperation(preparedDiscardQueues, 'prepared-discard', () =>
        runUnderWorktreeDeleteLimit(() =>
          performDiscardPreparedWorktree(
            repoPath,
            worktreePath,
            options,
            expectedLockReason,
            originalLockPath
          )
        )
      )
    )
  } finally {
    if (expectedLockReason) {
      bumpPreparationWorktreeScanGeneration(repoPath)
    } else {
      bumpWorktreeScanGeneration(repoPath)
    }
  }
}
