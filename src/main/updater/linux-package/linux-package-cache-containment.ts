import { createHash } from 'node:crypto'
import fs, { createReadStream } from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { LinuxRootPackageType } from '#shared/updater/update-status-types'

export const SHA512_BYTE_LENGTH = 64
export const DEFAULT_UPDATER_CACHE_DIR_NAME = 'orca-updater'
export const PENDING_DIRECTORY_NAME = 'pending'
export const UPDATE_INFO_FILE_NAME = 'update-info.json'
export const UPDATE_INFO_MAX_BYTES = 16 * 1024

const HAS_NOFOLLOW_DIR_FLAGS =
  typeof fs.constants.O_DIRECTORY === 'number' &&
  fs.constants.O_DIRECTORY !== 0 &&
  typeof fs.constants.O_NOFOLLOW === 'number' &&
  fs.constants.O_NOFOLLOW !== 0

const NOFOLLOW_DIR_FLAGS = HAS_NOFOLLOW_DIR_FLAGS
  ? fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW
  : 0

export type CachedEntryIdentity = {
  dev: number
  ino: number
  size: number
  mtimeMs: number
  kind: 'file' | 'directory' | 'symlink' | 'other'
}

export type RemoveCachedLinuxPackageOptions = {
  updaterCacheDirName?: string
  canMutate?: () => boolean
  expectedEntry?: CachedEntryIdentity
}

type PinnedPendingDirectory = {
  updaterPath: string
  updaterDev: number
  updaterIno: number
  pendingPath: string
  pendingDev: number
  pendingIno: number
  pendingFd: number
  leafPath: (fileName: string) => string
  close: () => Promise<void>
}

function codedError(message: string, code: string): Error & { code: string } {
  return Object.assign(new Error(message), { code })
}

function resolveDirectCacheChild(realCacheRoot: string, updaterDirName: string): string {
  if (!isValidDirectorySegment(updaterDirName)) {
    throw codedError('Invalid updater cache directory name', 'EINVAL')
  }
  const updaterPath = path.join(realCacheRoot, updaterDirName)
  if (path.dirname(updaterPath) !== realCacheRoot) {
    throw codedError('Invalid updater cache directory path', 'EINVAL')
  }
  return updaterPath
}

function isNonSymlinkDirectory(stats: fs.Stats): boolean {
  return !stats.isSymbolicLink() && stats.isDirectory()
}

// Serialize cache mutations across recovery actions and download preparation.
let cacheMutationTail: Promise<void> = Promise.resolve()

function withCacheMutationLock<T>(operation: () => Promise<T>): Promise<T> {
  const result = cacheMutationTail.then(operation, operation)
  cacheMutationTail = result.then(
    () => {},
    () => {}
  )
  return result
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function safeGet(obj: unknown, key: string): unknown {
  if (!isRecord(obj)) {
    return undefined
  }
  try {
    return obj[key]
  } catch {
    return undefined
  }
}

export function captureEntryIdentity(stats: fs.Stats): CachedEntryIdentity {
  return {
    dev: stats.dev,
    ino: stats.ino,
    size: stats.size,
    mtimeMs: stats.mtimeMs,
    kind: stats.isSymbolicLink()
      ? 'symlink'
      : stats.isDirectory()
        ? 'directory'
        : stats.isFile()
          ? 'file'
          : 'other'
  }
}

export function sameEntryIdentity(a: CachedEntryIdentity, b: CachedEntryIdentity): boolean {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeMs === b.mtimeMs &&
    a.kind === b.kind
  )
}

function createAbortError(): Error {
  const error = new Error('Operation aborted')
  error.name = 'AbortError'
  return error
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

export function isInsideDirectory(root: string, target: string): boolean {
  const relative = path.relative(root, target)
  return relative.length > 0 && !relative.startsWith('..') && !path.isAbsolute(relative)
}

export function getUpdaterCacheRoot(): string {
  // Match electron-updater’s XDG_CACHE_HOME handling, including relative paths.
  return process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache')
}

export function isValidDirectorySegment(name: string): boolean {
  return (
    name.length > 0 &&
    name !== '.' &&
    name !== '..' &&
    !name.includes('/') &&
    !name.includes('\\') &&
    !name.includes('\0')
  )
}

export function isValidPendingPackageFileName(
  fileName: string,
  packageType: LinuxRootPackageType
): boolean {
  return isValidDirectorySegment(fileName) && fileName.toLowerCase().endsWith(`.${packageType}`)
}

export function decodeExpectedDigest(sha512: string): Buffer | null {
  const trimmed = sha512.trim()
  const decoded = Buffer.from(trimmed, 'base64')
  if (decoded.byteLength !== SHA512_BYTE_LENGTH) {
    return null
  }
  // Round-trip standard base64: Buffer.from silently accepts malformed input.
  return decoded.toString('base64') === trimmed ? decoded : null
}

export function streamSha512(filePath: string, signal?: AbortSignal): Promise<Buffer> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError())
  }
  return new Promise((resolve, reject) => {
    const hash = createHash('sha512')
    const stream = createReadStream(filePath)
    let settled = false
    const settle = (fn: () => void): void => {
      if (settled) {
        return
      }
      settled = true
      signal?.removeEventListener('abort', onAbort)
      fn()
    }
    const onAbort = (): void => {
      stream.destroy()
      settle(() => reject(createAbortError()))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    stream.on('error', (error) => settle(() => reject(error)))
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => settle(() => resolve(hash.digest())))
  })
}

/** Read-only pending cache lookup; keeps in-root updater alias support separate from mutation containment. */
export async function resolveReadOnlyPendingCacheEntryPath(
  filePath: string,
  expectedPackageType?: LinuxRootPackageType
): Promise<string | null> {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath) || filePath.includes('\0')) {
    return null
  }
  const fileName = path.basename(filePath)
  if (expectedPackageType) {
    if (!isValidPendingPackageFileName(fileName, expectedPackageType)) {
      return null
    }
  } else if (!isValidDirectorySegment(fileName)) {
    return null
  }
  const cacheRoot = path.resolve(getUpdaterCacheRoot())
  const resolvedFilePath = path.resolve(filePath)
  let realCacheRoot: string
  try {
    realCacheRoot = path.resolve(await fsp.realpath(cacheRoot))
  } catch {
    return null
  }
  if (
    !isInsideDirectory(cacheRoot, resolvedFilePath) &&
    !isInsideDirectory(realCacheRoot, resolvedFilePath)
  ) {
    return null
  }
  const parentDir = path.dirname(resolvedFilePath)
  const parentStat = await fsp.lstat(parentDir)
  if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) {
    return null
  }
  const realParent = path.resolve(await fsp.realpath(parentDir))
  if (
    path.basename(realParent) !== PENDING_DIRECTORY_NAME ||
    path.dirname(path.dirname(realParent)) !== realCacheRoot
  ) {
    return null
  }
  const canonicalPath = path.join(realParent, fileName)
  if (
    path.dirname(canonicalPath) !== realParent ||
    !isInsideDirectory(realCacheRoot, canonicalPath)
  ) {
    return null
  }
  return canonicalPath
}

async function lstatOrNull(targetPath: string): Promise<fs.Stats | null> {
  try {
    return await fsp.lstat(targetPath)
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') {
      return null
    }
    throw error
  }
}

/** Read-only pending directory resolution; allows an in-root updater-directory alias while rejecting symlinked `pending` or escapes. */
export async function resolveReadOnlyPendingDirectory(
  realCacheRoot: string,
  updaterDirName: string
): Promise<{ pendingPath: string | null; isReadOnlyAlias: boolean } | null> {
  const configuredUpdaterPath = resolveDirectCacheChild(realCacheRoot, updaterDirName)
  const updaterStat = await lstatOrNull(configuredUpdaterPath)
  if (!updaterStat) {
    return null
  }
  let realUpdaterPath: string
  let isReadOnlyAlias = false
  if (updaterStat.isSymbolicLink()) {
    isReadOnlyAlias = true
    try {
      realUpdaterPath = path.resolve(await fsp.realpath(configuredUpdaterPath))
    } catch {
      throw codedError('Unsafe cache directory alias', 'ELOOP')
    }
    if (
      path.dirname(realUpdaterPath) !== realCacheRoot ||
      !isValidDirectorySegment(path.basename(realUpdaterPath))
    ) {
      throw codedError('Cache directory alias escapes cache root', 'ELOOP')
    }
    if (!isNonSymlinkDirectory(await fsp.lstat(realUpdaterPath))) {
      throw codedError('Unsafe cache directory', 'ENOTDIR')
    }
  } else if (updaterStat.isDirectory()) {
    realUpdaterPath = configuredUpdaterPath
  } else {
    throw codedError('Unsafe cache directory', 'ENOTDIR')
  }

  const pendingPath = path.join(realUpdaterPath, PENDING_DIRECTORY_NAME)
  const pendingStat = await lstatOrNull(pendingPath)
  if (!pendingStat) {
    return isReadOnlyAlias ? { pendingPath: null, isReadOnlyAlias: true } : null
  }
  if (
    !isNonSymlinkDirectory(pendingStat) ||
    path.resolve(await fsp.realpath(pendingPath)) !== pendingPath ||
    path.dirname(path.dirname(pendingPath)) !== realCacheRoot
  ) {
    throw codedError('Unsafe pending cache directory', 'ELOOP')
  }
  return { pendingPath, isReadOnlyAlias }
}

function procFdChildPath(fd: number, segment: string): string {
  if (!Number.isInteger(fd) || fd < 0 || !isValidDirectorySegment(segment)) {
    throw codedError('Invalid descriptor-relative path', 'EINVAL')
  }
  return `/proc/self/fd/${fd}/${segment}`
}

async function verifyProcSelfFdDirectory(
  fd: number,
  expectedDev: number,
  expectedIno: number
): Promise<void> {
  if (!Number.isInteger(fd) || fd < 0) {
    throw codedError('Invalid directory file descriptor', 'EBADF')
  }
  const fdStat = await fsp.stat(`/proc/self/fd/${fd}`).catch(() => null)
  if (
    !fdStat ||
    !fdStat.isDirectory() ||
    fdStat.dev !== expectedDev ||
    fdStat.ino !== expectedIno
  ) {
    throw codedError('Descriptor-relative path resolution is unavailable', 'ENOTSUP')
  }
}

async function openNoFollowDirectory(dirPath: string): Promise<{
  handle: fsp.FileHandle
  dev: number
  ino: number
}> {
  if (!HAS_NOFOLLOW_DIR_FLAGS) {
    throw codedError('No-follow directory open is unavailable', 'ENOTSUP')
  }
  const handle = await fsp.open(dirPath, NOFOLLOW_DIR_FLAGS)
  try {
    const [handleStat, pathStat] = await Promise.all([handle.stat(), fsp.lstat(dirPath)])
    if (
      !handleStat.isDirectory() ||
      pathStat.isSymbolicLink() ||
      !pathStat.isDirectory() ||
      pathStat.dev !== handleStat.dev ||
      pathStat.ino !== handleStat.ino
    ) {
      throw codedError('Unsafe cache directory', 'ELOOP')
    }
    return { handle, dev: handleStat.dev, ino: handleStat.ino }
  } catch (error) {
    await handle.close().catch(() => {})
    throw error
  }
}

async function openPinnedPendingDirectory(
  realCacheRoot: string,
  updaterDirName: string
): Promise<PinnedPendingDirectory> {
  const updaterPath = resolveDirectCacheChild(realCacheRoot, updaterDirName)
  const updater = await openNoFollowDirectory(updaterPath)
  const pendingPath = path.join(updaterPath, PENDING_DIRECTORY_NAME)
  try {
    await verifyProcSelfFdDirectory(updater.handle.fd, updater.dev, updater.ino)
    const pending = await openNoFollowDirectory(
      procFdChildPath(updater.handle.fd, PENDING_DIRECTORY_NAME)
    )
    try {
      await verifyProcSelfFdDirectory(pending.handle.fd, pending.dev, pending.ino)
      if (path.resolve(await fsp.realpath(pendingPath)) !== pendingPath) {
        throw codedError('Pending cache directory path mismatch', 'ELOOP')
      }
    } catch (error) {
      await pending.handle.close().catch(() => {})
      throw error
    }
    let closed = false
    return {
      updaterPath,
      updaterDev: updater.dev,
      updaterIno: updater.ino,
      pendingPath,
      pendingDev: pending.dev,
      pendingIno: pending.ino,
      pendingFd: pending.handle.fd,
      leafPath: (fileName: string) => {
        if (closed) {
          throw codedError('Pinned pending directory handle is closed', 'EBADF')
        }
        return procFdChildPath(pending.handle.fd, fileName)
      },
      close: async () => {
        if (closed) {
          return
        }
        closed = true
        await pending.handle.close().catch(() => {})
        await updater.handle.close().catch(() => {})
      }
    }
  } catch (error) {
    await updater.handle.close().catch(() => {})
    throw error
  }
}

async function verifyPinnedPendingDirectory(pinned: PinnedPendingDirectory): Promise<boolean> {
  try {
    const [updaterStat, pendingStat, pendingFdStat] = await Promise.all([
      fsp.lstat(pinned.updaterPath),
      fsp.lstat(pinned.pendingPath),
      fsp.stat(`/proc/self/fd/${pinned.pendingFd}`)
    ])
    return (
      !updaterStat.isSymbolicLink() &&
      updaterStat.isDirectory() &&
      updaterStat.dev === pinned.updaterDev &&
      updaterStat.ino === pinned.updaterIno &&
      !pendingStat.isSymbolicLink() &&
      pendingStat.isDirectory() &&
      pendingStat.dev === pinned.pendingDev &&
      pendingStat.ino === pinned.pendingIno &&
      pendingFdStat.isDirectory() &&
      pendingFdStat.dev === pinned.pendingDev &&
      pendingFdStat.ino === pinned.pendingIno
    )
  } catch {
    return false
  }
}

async function resolveMutationTarget(
  artifactPath: string,
  packageType: LinuxRootPackageType,
  updaterDirName: string
): Promise<{ fileName: string; resolvedParent: string; realCacheRoot: string } | null> {
  if (
    typeof artifactPath !== 'string' ||
    !path.isAbsolute(artifactPath) ||
    artifactPath.includes('\0')
  ) {
    return null
  }
  const fileName = path.basename(artifactPath)
  if (
    !isValidPendingPackageFileName(fileName, packageType) ||
    !isValidDirectorySegment(updaterDirName)
  ) {
    return null
  }
  const cacheRoot = path.resolve(getUpdaterCacheRoot())
  const resolvedPath = path.resolve(artifactPath)
  let realCacheRoot: string
  try {
    realCacheRoot = path.resolve(await fsp.realpath(cacheRoot))
  } catch {
    return null
  }
  if (
    !isInsideDirectory(cacheRoot, resolvedPath) &&
    !isInsideDirectory(realCacheRoot, resolvedPath)
  ) {
    return null
  }
  const resolvedParent = path.dirname(resolvedPath)
  const expectedLexicalPending = path.join(cacheRoot, updaterDirName, PENDING_DIRECTORY_NAME)
  const expectedRealPending = path.join(realCacheRoot, updaterDirName, PENDING_DIRECTORY_NAME)
  if (
    path.basename(resolvedPath) !== fileName ||
    (resolvedParent !== expectedLexicalPending && resolvedParent !== expectedRealPending)
  ) {
    return null
  }
  return { fileName, resolvedParent, realCacheRoot }
}

/** Safely deletes a broken cached `.deb`/`.rpm` inside the configured updater `pending` directory without following symlinks or deleting non-empty directories. */
export async function removeCachedLinuxPackageArtifact(
  artifact: { packageType: LinuxRootPackageType; path: string },
  options?: RemoveCachedLinuxPackageOptions
): Promise<boolean> {
  return withCacheMutationLock(async () => {
    if (options?.canMutate && !options.canMutate()) {
      return false
    }
    const updaterDirName = options?.updaterCacheDirName ?? DEFAULT_UPDATER_CACHE_DIR_NAME
    const target = await resolveMutationTarget(artifact.path, artifact.packageType, updaterDirName)
    if (!target) {
      return false
    }
    let pinned: PinnedPendingDirectory
    try {
      pinned = await openPinnedPendingDirectory(target.realCacheRoot, updaterDirName)
    } catch {
      return false
    }
    try {
      if (path.resolve(await fsp.realpath(target.resolvedParent)) !== pinned.pendingPath) {
        return false
      }
      if (!(await verifyPinnedPendingDirectory(pinned))) {
        return false
      }
      const fdLeafPath = pinned.leafPath(target.fileName)
      const stats = await lstatOrNull(fdLeafPath).catch(() => undefined)
      if (stats === null) {
        return true
      }
      if (!stats) {
        return false
      }
      if (
        options?.expectedEntry &&
        !sameEntryIdentity(captureEntryIdentity(stats), options.expectedEntry)
      ) {
        return false
      }
      if (options?.canMutate && !options.canMutate()) {
        return false
      }
      // Submit descriptor-relative mutation synchronously with zero await after canMutate().
      const mutation = stats.isDirectory() ? fsp.rmdir(fdLeafPath) : fsp.unlink(fdLeafPath)
      try {
        // Non-recursive only: never delete a non-empty obstructing directory.
        await mutation
        return true
      } catch (error) {
        return isRecord(error) && error.code === 'ENOENT'
      }
    } finally {
      await pinned.close()
    }
  })
}
