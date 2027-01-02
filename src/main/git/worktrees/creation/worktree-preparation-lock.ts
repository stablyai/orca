import {
  formatPreparationCheckoutIdentity,
  parsePreparationCheckoutIdentity,
  writePreparationOwnershipMarker,
  type PreparationCheckoutIdentity
} from './worktree-preparation-ownership-marker'
import { canonicalWorktreePath } from '../catalog/worktree-path-comparison'
import type { WorktreePreparationOperation } from './worktree-preparation-operation'
import { lstat, readFile, realpath, unlink, writeFile } from 'node:fs/promises'
import { dirname, join, posix, win32 } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { isWindowsAbsolutePathLike } from '#shared/file-access/cross-platform-path'
import {
  resolveGitMetadataPath,
  resolveWorktreeHostPath,
  type GitMetadataPathOptions
} from '#shared/git/metadata/git-metadata-path'
import { toHostFilesystemPath } from '../../../filesystem/host-tree-removal'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  getErrorCode,
  gitExecOptions,
  type GitWorktreeExecOptions
} from '../worktree-operation-options'

export class WorktreePreparationLockOwnershipError extends Error {
  constructor(
    cause?: unknown,
    readonly replaced = false
  ) {
    super('The prepared worktree lock owner changed', { cause })
  }
}

function resolveWorktreePreparationLockPath(
  worktreePath: string,
  rawLockPath: string,
  rawCommonDir: string,
  options: GitMetadataPathOptions = {}
): string {
  const lockPath = resolveGitMetadataPath(worktreePath, rawLockPath, options)
  const commonDir = resolveGitMetadataPath(worktreePath, rawCommonDir, options)
  if (!lockPath || !commonDir) {
    throw new Error('Git did not return a linked worktree lock path')
  }
  const paths = isWindowsAbsolutePathLike(lockPath) ? win32 : posix
  const segments = paths.relative(commonDir, lockPath).split(paths.sep)
  if (
    segments.length !== 3 ||
    segments[0] !== 'worktrees' ||
    !segments[1] ||
    segments[2] !== 'locked'
  ) {
    throw new Error('Git did not return a linked worktree lock path')
  }
  return lockPath
}

async function readPreparationLockPath(
  worktreePath: string,
  options: GitWorktreeExecOptions
): Promise<string> {
  const { stdout } = await gitExecFileAsync(
    ['rev-parse', '--git-path', 'locked', '--git-common-dir'],
    gitExecOptions(worktreePath, options)
  )
  options.signal?.throwIfAborted()
  const [lock, common, end, ...extra] = stdout.split('\n')
  // Newlines in a path make the combined response ambiguous; read each pointer separately.
  const [rawLock, rawCommon] =
    lock && common && end === '' && extra.length === 0
      ? [lock, common]
      : await Promise.all(
          [
            ['rev-parse', '--git-path', 'locked'],
            ['rev-parse', '--git-common-dir']
          ].map(async (args) => {
            const result = await gitExecFileAsync(args, gitExecOptions(worktreePath, options))
            return result.stdout
          })
        )
  return toHostFilesystemPath(
    resolveWorktreePreparationLockPath(worktreePath, rawLock, rawCommon, options)
  )
}

const CHECKOUT_IDENTITY_FILE = 'orca-checkout-identity'

type CheckoutIdentity = PreparationCheckoutIdentity

async function readCheckoutIdentity(
  hostPath: string,
  signal?: AbortSignal
): Promise<CheckoutIdentity | null> {
  const stats = await lstat(toHostFilesystemPath(hostPath), { bigint: true })
  signal?.throwIfAborted()
  if (!stats.isDirectory() || stats.ino <= 0n) {
    return null
  }
  return {
    dev: stats.dev,
    ino: stats.ino,
    birthtimeNs: stats.birthtimeNs > 0n ? stats.birthtimeNs : 0n
  }
}

/** Refresh recorded checkout identity when CoW seeding replaces the prepared directory inode. */
export async function refreshPreparationCheckoutIdentity(
  gitDir: string,
  hostPath: string,
  signal?: AbortSignal
): Promise<void> {
  const identityPath = toHostFilesystemPath(join(gitDir, CHECKOUT_IDENTITY_FILE))
  try {
    await lstat(identityPath)
  } catch {
    // Only refresh when an identity file was originally recorded (Git without `add --lock --reason`).
    return
  }
  const identity = await readCheckoutIdentity(hostPath, signal).catch(() => null)
  if (!identity) {
    return
  }
  await writeFile(identityPath, `${identity.dev}:${identity.ino}:${identity.birthtimeNs}\n`).catch(
    () => {}
  )
}
/** Proves a directory missing its .git file is still the original prepared checkout, not a replacement. */
export async function matchesRecordedPreparationCheckoutIdentity(
  gitDir: string,
  hostPath: string,
  signal?: AbortSignal
): Promise<boolean> {
  try {
    const raw = await readFile(toHostFilesystemPath(join(gitDir, CHECKOUT_IDENTITY_FILE)), 'utf8')
    signal?.throwIfAborted()
    const recorded = parsePreparationCheckoutIdentity(raw)
    if (!recorded) {
      return false
    }
    const current = await readCheckoutIdentity(hostPath, signal)
    return (
      current !== null &&
      current.dev === recorded.dev &&
      current.ino === recorded.ino &&
      (recorded.birthtimeNs === 0n ||
        current.birthtimeNs === 0n ||
        current.birthtimeNs === recorded.birthtimeNs)
    )
  } catch {
    return false
  }
}

/** Captures the checkout directory's filesystem identity before lock verification so a post-verify replacement cannot be recorded. */
export async function readPreparationCheckoutIdentity(
  worktreePath: string,
  options: GitWorktreeExecOptions
): Promise<CheckoutIdentity | null> {
  const hostPath = resolveWorktreeHostPath(worktreePath, options)
  if (!hostPath) {
    return null
  }
  return readCheckoutIdentity(hostPath, options.signal).catch(() => null)
}

/** Writes a previously captured checkout identity once our preparation lock is verified. */
export async function writePreparationCheckoutIdentity(
  lockPath: string,
  identity: CheckoutIdentity | null,
  operation?: WorktreePreparationOperation,
  ownership?: {
    worktreePath: string
    lockReason: string
    options?: GitMetadataPathOptions
  }
): Promise<void> {
  if (!identity) {
    return
  }
  const writingIdentity = writeFile(
    toHostFilesystemPath(join(dirname(lockPath), CHECKOUT_IDENTITY_FILE)),
    `${formatPreparationCheckoutIdentity(identity)}\n`,
    { flag: 'wx' }
  ).catch(() => {})
  await (operation ? operation.trackWriter(writingIdentity) : writingIdentity)
  if (ownership) {
    await writePreparationOwnershipMarker(lockPath, identity, ownership, operation)
  }
}

export async function lockWorktreePreparation(
  worktreePath: string,
  lockReason: string,
  options: GitWorktreeExecOptions,
  operation?: WorktreePreparationOperation
): Promise<string> {
  const identity = await readPreparationCheckoutIdentity(worktreePath, options)
  const lockPath = await readPreparationLockPath(worktreePath, options)
  options.signal?.throwIfAborted()
  // Git's own lock marker is a reason plus newline; exclusive creation preserves another owner.
  try {
    const writing = writeFile(lockPath, `${lockReason}\n`, { flag: 'wx' })
    await (operation ? operation.trackWriter(writing) : writing)
  } catch (error) {
    if (getErrorCode(error) === 'EEXIST') {
      throw new WorktreePreparationLockOwnershipError()
    }
    throw error
  }
  await writePreparationCheckoutIdentity(lockPath, identity, operation, {
    worktreePath,
    lockReason,
    options
  })
  return lockPath
}

export async function unlockWorktreePreparation(
  worktreePath: string,
  expectedLockReason: string,
  options: GitWorktreeExecOptions
): Promise<void> {
  const lockPath = await readPreparationLockPath(worktreePath, options)
  await unlockWorktreePreparationAtPath(lockPath, expectedLockReason, options.signal)
}

/** A move preserves the linked administration directory already verified by finalization. */
export async function unlockWorktreePreparationAtPath(
  lockPath: string,
  expectedLockReason: string,
  signal?: AbortSignal,
  operation?: WorktreePreparationOperation
): Promise<void> {
  await verifyWorktreePreparationLockAtPath(lockPath, expectedLockReason, signal)
  const writing = unlink(lockPath)
  await (operation ? operation.trackWriter(writing) : writing).catch((error: unknown) => {
    throw new WorktreePreparationLockOwnershipError(error)
  })
}

/** Once its branch is attached, a folder stays hidden only while the lock is still ours. */
export async function releaseAttachedWorktreePreparation(
  ...args: Parameters<typeof unlockWorktreePreparationAtPath>
): Promise<void> {
  const unlock = (): Promise<void> =>
    unlockWorktreePreparationAtPath(...args).catch((error: unknown) => {
      const ours =
        !(error instanceof WorktreePreparationLockOwnershipError) ||
        !(error.replaced || getErrorCode(error.cause) === 'ENOENT')
      if (ours) {
        throw error
      }
    })
  // Windows can hold the lock file for a moment.
  await unlock().catch(() => delay(1_000, undefined, { signal: args[2] }).then(unlock))
}

export async function verifyWorktreePreparationLock(
  worktreePath: string,
  expectedLockReason: string,
  options: GitWorktreeExecOptions
): Promise<string> {
  const lockPath = await readPreparationLockPath(worktreePath, options)
  await verifyWorktreePreparationLockAtPath(lockPath, expectedLockReason, options.signal)
  return lockPath
}

export async function verifyWorktreePreparationLockAtPath(
  lockPath: string,
  expectedLockReason: string,
  signal?: AbortSignal
): Promise<void> {
  const lockReason = await readFile(lockPath, 'utf8').catch((error: unknown) => {
    throw new WorktreePreparationLockOwnershipError(error)
  })
  if (lockReason !== `${expectedLockReason}\n`) {
    throw new WorktreePreparationLockOwnershipError(undefined, true)
  }
  signal?.throwIfAborted()
}

export async function verifyOriginalPreparationDirectory(
  gitDir: string,
  originalLockPath: string
): Promise<void> {
  const [actual, original] = await Promise.all([
    realpath(gitDir),
    realpath(dirname(originalLockPath))
  ])
  if (canonicalWorktreePath(actual) !== canonicalWorktreePath(original)) {
    throw new WorktreePreparationLockOwnershipError(undefined, true)
  }
}
