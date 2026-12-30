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

const NOFOLLOW_DIR_FLAGS =
  fs.constants.O_RDONLY | (fs.constants.O_DIRECTORY ?? 0) | (fs.constants.O_NOFOLLOW ?? 0)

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

export type PinnedPendingDirectory = {
  updaterPath: string
  updaterDev: number
  updaterIno: number
  pendingPath: string
  pendingDev: number
  pendingIno: number
  close: () => Promise<void>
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
    const onAbort = (): void => {
      stream.destroy()
      finishReject(createAbortError())
    }
    const finishResolve = (digest: Buffer): void => {
      if (settled) {
        return
      }
      settled = true
      signal?.removeEventListener('abort', onAbort)
      resolve(digest)
    }
    const finishReject = (error: unknown): void => {
      if (settled) {
        return
      }
      settled = true
      signal?.removeEventListener('abort', onAbort)
      reject(error)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    stream.on('error', finishReject)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => finishResolve(hash.digest()))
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
  const realParent = path.resolve(await fsp.realpath(path.dirname(resolvedFilePath)))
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

async function openNoFollowDirectory(dirPath: string): Promise<{
  handle: fsp.FileHandle
  dev: number
  ino: number
}> {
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
      throw Object.assign(new Error('Unsafe cache directory'), { code: 'ELOOP' })
    }
    return { handle, dev: handleStat.dev, ino: handleStat.ino }
  } catch (error) {
    await handle.close().catch(() => {})
    throw error
  }
}

export async function openPinnedPendingDirectory(
  realCacheRoot: string,
  updaterDirName: string
): Promise<PinnedPendingDirectory> {
  if (!isValidDirectorySegment(updaterDirName)) {
    throw Object.assign(new Error('Invalid updater cache directory name'), { code: 'EINVAL' })
  }
  const updaterPath = path.join(realCacheRoot, updaterDirName)
  if (path.dirname(updaterPath) !== realCacheRoot) {
    throw Object.assign(new Error('Invalid updater cache directory path'), { code: 'EINVAL' })
  }
  const updater = await openNoFollowDirectory(updaterPath)
  const pendingPath = path.join(updaterPath, PENDING_DIRECTORY_NAME)
  try {
    const pending = await openNoFollowDirectory(pendingPath)
    try {
      if (path.resolve(await fsp.realpath(pendingPath)) !== pendingPath) {
        throw Object.assign(new Error('Pending cache directory path mismatch'), { code: 'ELOOP' })
      }
    } catch (error) {
      await pending.handle.close().catch(() => {})
      throw error
    }
    return {
      updaterPath,
      updaterDev: updater.dev,
      updaterIno: updater.ino,
      pendingPath,
      pendingDev: pending.dev,
      pendingIno: pending.ino,
      close: async () => {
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
    const [updaterStat, pendingStat] = await Promise.all([
      fsp.lstat(pinned.updaterPath),
      fsp.lstat(pinned.pendingPath)
    ])
    return (
      !updaterStat.isSymbolicLink() &&
      updaterStat.isDirectory() &&
      updaterStat.dev === pinned.updaterDev &&
      updaterStat.ino === pinned.updaterIno &&
      !pendingStat.isSymbolicLink() &&
      pendingStat.isDirectory() &&
      pendingStat.dev === pinned.pendingDev &&
      pendingStat.ino === pinned.pendingIno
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
      const targetPath = path.join(pinned.pendingPath, target.fileName)
      if (path.dirname(targetPath) !== pinned.pendingPath) {
        return false
      }
      let stats: fs.Stats
      try {
        stats = await fsp.lstat(targetPath)
      } catch (error) {
        return isRecord(error) && error.code === 'ENOENT'
      }
      if (
        options?.expectedEntry &&
        !sameEntryIdentity(captureEntryIdentity(stats), options.expectedEntry)
      ) {
        return false
      }
      if (
        (options?.canMutate && !options.canMutate()) ||
        !(await verifyPinnedPendingDirectory(pinned))
      ) {
        return false
      }
      try {
        // Non-recursive only: never delete a non-empty obstructing directory.
        await (stats.isDirectory() ? fsp.rmdir(targetPath) : fsp.unlink(targetPath))
        return true
      } catch (error) {
        return isRecord(error) && error.code === 'ENOENT'
      }
    } finally {
      await pinned.close()
    }
  })
}
