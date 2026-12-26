// Host deletion needs bounded Windows lock retries and unpatched fs for Electron’s .asar handling.

import { getErrorCode } from '../git/worktrees/worktree-operation-options'
import { parseGitdirMarkerPayload } from '../../shared/git/metadata/gitdir-marker-payload'
import {
  CheckoutIdentityRefusal,
  differentCheckoutAtPathError
} from '../../shared/worktree/removal/removal'
import { join, resolve, win32 } from 'node:path'
import {
  lstat,
  lstatBigInt,
  readUtf8File,
  readdir,
  rename,
  rm,
  rmdir,
  unlink
} from './asar-transparent-fs'
import { isWindowsAbsolutePathLike } from '../../shared/file-access/cross-platform-path'
import { isWslUncPath } from '../../shared/file-access/wsl-paths'
import { removeTree } from '../../shared/file-write/windows-transient-lock-removal'
import {
  describeRemovalFailure,
  describeRemovalFailureWithProcesses,
  handleCheckoutRemovalFailure
} from './host-tree-removal-failure'

/** Convert a native host filesystem path to the Win32 long-path namespace. */
export function toHostFilesystemPath(targetPath: string): string {
  // WSL callers supply POSIX paths even on Windows; do not interpret them as drive-relative paths.
  return process.platform === 'win32' &&
    isWindowsAbsolutePathLike(targetPath) &&
    !isWslUncPath(targetPath)
    ? win32.toNamespacedPath(targetPath)
    : targetPath
}

// Node deletion uses Win32 long paths even after Git has verified the target.
export const toHostRemovalPath = toHostFilesystemPath

/** Recursively remove a host directory tree, retrying transient Windows locks as whole passes. */
export async function removeHostTree(
  targetPath: string,
  options: {
    signal?: AbortSignal
    beforeAttempt?: () => Promise<boolean>
    identifyBlockingProcesses?: boolean
  } = {}
): Promise<void> {
  const { signal, beforeAttempt, identifyBlockingProcesses = false } = options
  try {
    await removeTree(toHostRemovalPath(targetPath), {
      signal,
      rm: beforeAttempt
        ? async (path, rmOptions) => {
            if (!(await beforeAttempt())) {
              return
            }
            signal?.throwIfAborted()
            await rm(path, rmOptions)
          }
        : rm
    })
  } catch (error) {
    throw identifyBlockingProcesses
      ? await describeRemovalFailureWithProcesses(error, targetPath, signal)
      : describeRemovalFailure(error)
  }
}

async function deleteHostChildren(root: string, names: readonly string[]): Promise<void> {
  const results = await Promise.allSettled(
    names.map((name) => rm(join(root, name), { recursive: true, force: true }))
  )
  const failures = results.filter((result) => result.status === 'rejected')
  const failure =
    failures.find(({ reason }) => !['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(reason?.code)) ??
    failures[0]
  if (failure) {
    throw failure.reason
  }
}

/** Windows empties a folder that is a process's working directory but cannot remove it; a same-name rename fails first. */
async function assertRootNotHeldOnWindows(root: string): Promise<void> {
  if (process.platform !== 'win32') {
    return
  }
  await rename(root, root).catch((error: unknown) => {
    // Files open inside the folder give EPERM; deleting those can still succeed.
    if (getErrorCode(error) === 'EBUSY') {
      throw error
    }
  })
}

function orNullIfMissing<T>(promise: Promise<T>): Promise<T | null> {
  return promise.catch((error: unknown) => {
    const code = getErrorCode(error)
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return null
    }
    throw error
  })
}

async function inspectHostDirectoryRoot(
  root: string,
  targetPath: string,
  expected?: { dev?: bigint; ino?: bigint } | string,
  checkoutRootId?: string
): Promise<{ dev?: bigint; ino?: bigint } | null> {
  const entry =
    process.platform === 'darwin' && checkoutRootId
      ? await inspectFinderCleanupRoot(root, checkoutRootId)
      : await orNullIfMissing(lstatBigInt(root))
  if (!entry) {
    return null
  }
  if (
    !entry.isDirectory() ||
    (typeof entry.isSymbolicLink === 'function' && entry.isSymbolicLink())
  ) {
    throw new Error(`Refusing to delete unregistered worktree path: ${targetPath}`)
  }
  const expectedKey =
    typeof expected === 'string'
      ? expected
      : expected?.ino !== undefined
        ? `${expected.dev}:${expected.ino}`
        : undefined
  if (expectedKey && entry.ino !== undefined && `${entry.dev}:${entry.ino}` !== expectedKey) {
    throw differentCheckoutAtPathError(targetPath)
  }
  return entry
}

/** Keep checkout proof out of recursive walks; one shared budget covers children and the final rmdir. */
export async function removeHostCheckout(
  targetPath: string,
  authorize: (checkClean: boolean) => Promise<boolean>,
  signal?: AbortSignal,
  verifyBeforeChildDelete?: () => Promise<boolean>,
  expectedRoot?: { dev?: bigint; ino?: bigint }
): Promise<void> {
  const root = toHostRemovalPath(targetPath)
  let initialRoot = expectedRoot
  let markerGone = false
  try {
    await removeTree(root, {
      signal,
      rm: async () => {
        if (markerGone) {
          await authorize(false)
        } else {
          markerGone = !(await authorize(true))
          if (!markerGone) {
            const currentRoot = await inspectHostDirectoryRoot(root, targetPath, initialRoot)
            if (!currentRoot) {
              return
            }
            initialRoot ??= currentRoot
            const names = await namesExceptCheckoutMarker(root)
            if (!(await inspectHostDirectoryRoot(root, targetPath, initialRoot))) {
              return
            }
            if (verifyBeforeChildDelete) {
              markerGone = !(await verifyBeforeChildDelete())
            }
            if (!markerGone) {
              await assertRootNotHeldOnWindows(root)
              await deleteHostChildren(root, names)
              // Child promises settled; their internal Node sibling walks may still be running.
              markerGone = !(await authorize(false))
              if (!markerGone) {
                if (!(await inspectHostDirectoryRoot(root, targetPath, initialRoot))) {
                  return
                }
                await unlink(join(root, '.git')).catch((error: unknown) => {
                  if (getErrorCode(error) !== 'ENOENT') {
                    throw error
                  }
                })
                markerGone = true
              }
            }
          }
        }
        initialRoot = (await inspectHostDirectoryRoot(root, targetPath, initialRoot)) ?? undefined
        if (!initialRoot) {
          return
        }
        await removeHostEmptyDirectory(root)
      }
    })
  } catch (error) {
    const verifyRoot = async () =>
      !initialRoot || Boolean(await inspectHostDirectoryRoot(root, targetPath, initialRoot))
    await handleCheckoutRemovalFailure(root, targetPath, error, markerGone, verifyRoot, signal)
  }
}

// The volume decides case folding: `.GIT` is the marker only if it is the same file `.git` resolves to.
async function namesExceptCheckoutMarker(root: string): Promise<string[]> {
  const names = await readdir(root)
  if (names.includes('.git')) {
    return names.filter((name) => name !== '.git')
  }
  // A case-folding volume may list the marker under another spelling; only the entry `.git` resolves to is it.
  const marker = await lstatBigInt(join(root, '.git')).catch(() => null)
  const kept: string[] = []
  for (const name of names) {
    if (name.toLowerCase() === '.git' && marker) {
      const entry = await lstatBigInt(join(root, name)).catch(() => null)
      if (entry && entry.ino === marker.ino && entry.dev === marker.dev) {
        continue
      }
    }
    kept.push(name)
  }
  return kept
}

async function inspectHostCheckoutMarker(
  markerPath: string,
  targetPath: string
): Promise<{ identity: string; dev: bigint; ino: bigint } | null> {
  const entry = await orNullIfMissing(lstatBigInt(markerPath))
  if (!entry) {
    return null
  }
  if (!entry.isFile()) {
    throw differentCheckoutAtPathError(targetPath)
  }
  const contents = await orNullIfMissing(readUtf8File(markerPath))
  const after = contents === null ? null : await orNullIfMissing(lstatBigInt(markerPath))
  if (!after) {
    return null
  }
  const gitdir =
    after.isFile() && after.dev === entry.dev && after.ino === entry.ino
      ? parseGitdirMarkerPayload(contents!)
      : null
  if (!gitdir) {
    throw differentCheckoutAtPathError(targetPath)
  }
  return { identity: `${gitdir}#${entry.ino}`, dev: entry.dev, ino: entry.ino }
}

/** Delete a checkout Git no longer registers, `.git` last, so a failure keeps the link that proves whose folder it is. */
export async function removeUnregisteredHostCheckout(
  targetPath: string,
  signal?: AbortSignal,
  markerOptions: {
    expectedMarker?: string
    forbidAnyMarker?: boolean
    expectedRoot?: string
    checkoutRootId?: string
    requireMarker?: boolean
    identifyBlockingProcesses?: boolean
  } = {}
): Promise<void> {
  const {
    expectedMarker,
    forbidAnyMarker = false,
    expectedRoot,
    checkoutRootId,
    requireMarker
  } = markerOptions
  const identifyProcesses = markerOptions.identifyBlockingProcesses ?? true
  const root = toHostRemovalPath(targetPath)
  const initialRoot = await inspectHostDirectoryRoot(root, targetPath, expectedRoot, checkoutRootId)
  if (!initialRoot) {
    return
  }

  const markerPath = join(root, '.git')
  const initial = await inspectHostCheckoutMarker(markerPath, targetPath)
  if (
    initial &&
    (forbidAnyMarker || (expectedMarker !== undefined && initial.identity !== expectedMarker))
  ) {
    throw differentCheckoutAtPathError(targetPath)
  }
  if (initial) {
    const verifyMarker = async (): Promise<boolean> => {
      if (!(await inspectHostDirectoryRoot(root, targetPath, initialRoot, checkoutRootId))) {
        return false
      }
      const current = await inspectHostCheckoutMarker(markerPath, targetPath)
      if (!current) {
        return false
      }
      // The identity already carries the inode.
      if (current.dev !== initial.dev || current.identity !== initial.identity) {
        throw differentCheckoutAtPathError(targetPath)
      }
      return true
    }
    await removeHostCheckout(targetPath, verifyMarker, signal, verifyMarker, initialRoot)
    return
  }

  let swept = Boolean(requireMarker)
  const assertMarkerlessRoot = async (): Promise<boolean> => {
    if (!(await inspectHostDirectoryRoot(root, targetPath, initialRoot, checkoutRootId))) {
      return false
    }
    if ((await orNullIfMissing(lstat(markerPath))) !== null) {
      throw differentCheckoutAtPathError(targetPath)
    }
    return true
  }
  try {
    await removeTree(root, {
      signal,
      rm: async () => {
        if (!(await assertMarkerlessRoot())) {
          return
        }
        if (!swept) {
          const names = await namesExceptCheckoutMarker(root)
          if (!(await assertMarkerlessRoot())) {
            return
          }
          await deleteHostChildren(root, names)
          swept = true
          if (!(await assertMarkerlessRoot())) {
            return
          }
        }
        await removeHostDirectoryHoldingOnlyDsStore(root, assertMarkerlessRoot)
      }
    })
  } catch (error) {
    const verifyRoot = async () =>
      Boolean(await inspectHostDirectoryRoot(root, targetPath, initialRoot, checkoutRootId))
    await handleCheckoutRemovalFailure(
      root,
      targetPath,
      error,
      swept,
      verifyRoot,
      signal,
      identifyProcesses
    )
  }
}

export async function removeHostEmptyDirectory(targetPath: string): Promise<void> {
  const root = toHostRemovalPath(targetPath)
  try {
    await rmdir(root)
  } catch (error) {
    // Windows rmdir can report ENOENT for an existing regular-file replacement.
    if (getErrorCode(error) === 'ENOENT' && (await orNullIfMissing(lstat(root))) === null) {
      return
    }
    throw error
  }
}

type FinderRoot = Awaited<ReturnType<typeof lstatBigInt>>

// Resumed deletes can outlive an inode. Only pin real directories with a creation timestamp.
function finderRootId(root: FinderRoot | null): string | undefined {
  return root?.isDirectory() && root.dev > 0n && root.ino > 0n && root.birthtimeNs > 0n
    ? `${root.dev}:${root.ino}:${root.birthtimeNs}`
    : undefined
}

export async function readFinderCleanupRootId(targetPath: string): Promise<string | undefined> {
  return finderRootId(await lstatBigInt(resolve(targetPath)).catch(() => null))
}

// Bypass partial-removal recovery without discarding the interrupted removal record.
export class FinderCleanupIdentityRefusal extends CheckoutIdentityRefusal {}

export async function inspectFinderCleanupRoot(
  targetPath: string,
  expected: string
): Promise<FinderRoot | null> {
  const root = await orNullIfMissing(lstatBigInt(resolve(targetPath))).catch(() => undefined)
  if (root === undefined || (root && finderRootId(root) !== expected)) {
    // A new checkout owns this path. Discard the old removal without reading its marker.
    if (root?.isDirectory() && (await orNullIfMissing(lstat(join(targetPath, '.git')))) !== null) {
      throw differentCheckoutAtPathError(targetPath)
    }
    throw new FinderCleanupIdentityRefusal(
      `Orca could not verify the original checkout folder at ${targetPath}. Inspect the folder and move any replacement aside before retrying cleanup.`
    )
  }
  return root
}

const DS_STORE_RETRIES = 3

/** Finder can write `.DS_Store` into a folder mid-delete; anything else in it still fails the rmdir. */
export async function removeHostDirectoryHoldingOnlyDsStore(
  targetPath: string,
  assertRoot: () => Promise<boolean>
): Promise<void> {
  const root = toHostRemovalPath(targetPath)
  for (let retries = 0; ; retries += 1) {
    if (process.platform === 'darwin' && !(await assertRoot())) {
      return
    }
    try {
      await removeHostEmptyDirectory(root)
      return
    } catch (error) {
      if (
        process.platform !== 'darwin' ||
        getErrorCode(error) !== 'ENOTEMPTY' ||
        retries >= DS_STORE_RETRIES
      ) {
        throw error
      }
      if (!(await assertRoot())) {
        return
      }
      if (!(await clearLoneDsStore(root, assertRoot))) {
        throw error
      }
    }
  }
}

async function clearLoneDsStore(
  root: string,
  assertRoot: () => Promise<boolean>
): Promise<boolean> {
  try {
    const names = await readdir(root)
    if (names.length === 0) {
      return true
    }
    if (names.length > 1 || names[0] !== '.DS_Store') {
      return false
    }
    const dsStorePath = join(root, '.DS_Store')
    const entry = await orNullIfMissing(lstat(dsStorePath))
    if (!entry) {
      return true
    }
    if (!entry.isFile() || !(await assertRoot())) {
      return false
    }
    await orNullIfMissing(unlink(dsStorePath))
    return true
  } catch (error) {
    if (error instanceof CheckoutIdentityRefusal) {
      throw error
    }
    return false
  }
}
