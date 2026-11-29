import { constants as fsConstants } from 'node:fs'
import { lstat, open, realpath, stat } from 'node:fs/promises'
import { errnoCodeOrUnknown } from '../../shared/errors/errno-code'
import {
  normalizeRuntimePathForComparison,
  relativePathInsideRoot
} from '../../shared/file-access/cross-platform-path'
import { loadWindowsSecurityAsync } from '../../shared/secure-storage/windows-security-addon'
import {
  ensureRealDirectoryChain,
  resolvePhysicalPathUnderRoot,
  resolvePhysicalRoot
} from './bot-home-physical-containment'

export type DirectoryIdentity = { dev: number; ino: number; realDir: string }

export const sameDirectoryIdentity = (a: DirectoryIdentity, b: DirectoryIdentity): boolean =>
  a.dev === b.dev && a.ino === b.ino && a.realDir === b.realDir

export function isMissingWin32Code(error: unknown): boolean {
  const code =
    error instanceof Error && 'win32Code' in error && typeof error.win32Code === 'number'
      ? error.win32Code
      : undefined
  return code === 2 || code === 3
}

export function isInvalidOrReparseWin32Code(error: unknown): boolean {
  const code =
    error instanceof Error && 'win32Code' in error && typeof error.win32Code === 'number'
      ? error.win32Code
      : undefined
  return code === 13 || code === 267 || code === 1920 || code === 4390
}

export async function verifyRealDirectoryIdentity(
  dirPath: string,
  rootPath?: string
): Promise<DirectoryIdentity> {
  const realRoot = rootPath !== undefined ? await resolvePhysicalRoot(rootPath) : undefined
  const targetDir =
    rootPath !== undefined ? await resolvePhysicalPathUnderRoot(rootPath, dirPath) : dirPath
  let entry: Awaited<ReturnType<typeof lstat>>
  try {
    entry = await lstat(targetDir)
  } catch (error) {
    if (errnoCodeOrUnknown(error) === 'ENOENT') {
      throw new Error('bot_home_symlink_escape')
    }
    throw error
  }
  if (entry.isSymbolicLink() || !entry.isDirectory()) {
    throw new Error('bot_home_symlink_escape')
  }
  const realDir = await realpath(targetDir)
  if (realRoot !== undefined && relativePathInsideRoot(realRoot, realDir) === null) {
    throw new Error('bot_home_symlink_escape')
  }
  return { dev: entry.dev, ino: entry.ino, realDir }
}

export async function resolveKernelPinnedDirPath(
  fd: number,
  dirStat: { dev: number; ino: number }
): Promise<string> {
  const candidate =
    process.platform === 'linux'
      ? `/proc/self/fd/${fd}`
      : process.platform === 'darwin'
        ? `/.vol/${dirStat.dev}/${dirStat.ino}`
        : null
  if (!candidate) {
    throw new Error('bot_home_symlink_escape')
  }
  let pinnedStat: Awaited<ReturnType<typeof stat>>
  try {
    pinnedStat = await stat(candidate)
  } catch {
    throw new Error('bot_home_symlink_escape')
  }
  if (
    !pinnedStat.isDirectory() ||
    pinnedStat.dev !== dirStat.dev ||
    pinnedStat.ino !== dirStat.ino
  ) {
    throw new Error('bot_home_symlink_escape')
  }
  return candidate
}

async function canonicalTargetDirectory(
  parentDirPath: string,
  rootPath: string | undefined
): Promise<{ targetDir: string; realRoot: string | undefined }> {
  if (rootPath !== undefined) {
    const [realRoot, targetDir] = await Promise.all([
      resolvePhysicalRoot(rootPath),
      resolvePhysicalPathUnderRoot(rootPath, parentDirPath)
    ])
    return { targetDir, realRoot }
  }
  return { targetDir: await resolvePhysicalRoot(parentDirPath), realRoot: undefined }
}

/**
 * Opens and verifies `parentDirPath` under `rootPath`, running `fn` against a handle-pinned
 * directory path (`/.vol/<dev>/<ino>` on macOS, `/proc/self/fd/<fd>` on Linux, or an open
 * non-`FILE_SHARE_DELETE` Win32 directory handle on Windows). Refuses closed if unpinnable.
 */
export async function withPinnedRealDirectory<T>(
  parentDirPath: string,
  rootPath: string | undefined,
  fn: (pinnedParentDir: string) => Promise<T>,
  options?: { createIfMissing?: boolean; allowMissing?: boolean; syncAfter?: boolean }
): Promise<T> {
  if (options?.createIfMissing !== false) {
    await ensureRealDirectoryChain(parentDirPath, rootPath)
  }
  const { targetDir, realRoot } = await canonicalTargetDirectory(parentDirPath, rootPath)

  if (process.platform === 'win32') {
    const security = await loadWindowsSecurityAsync()
    if ('error' in security || !security.addon.hasNativeExport('openPinnedDirectory')) {
      throw new Error('bot_home_symlink_escape')
    }
    let pinned: ReturnType<typeof security.addon.openPinnedDirectory>
    try {
      pinned = security.addon.openPinnedDirectory(targetDir)
    } catch (error) {
      if (isMissingWin32Code(error)) {
        if (options?.allowMissing) {
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
        }
        throw new Error('bot_home_symlink_escape')
      }
      if (isInvalidOrReparseWin32Code(error)) {
        throw new Error('bot_home_symlink_escape')
      }
      throw error
    }
    try {
      const verified = await verifyRealDirectoryIdentity(targetDir, realRoot)
      if (
        normalizeRuntimePathForComparison(pinned.finalPath) !==
          normalizeRuntimePathForComparison(verified.realDir) ||
        (realRoot !== undefined && relativePathInsideRoot(realRoot, pinned.finalPath) === null)
      ) {
        throw new Error('bot_home_symlink_escape')
      }
      return await fn(pinned.finalPath)
    } finally {
      pinned.close()
    }
  }

  const openFlags =
    fsConstants.O_RDONLY | (fsConstants.O_DIRECTORY ?? 0) | (fsConstants.O_NOFOLLOW ?? 0)
  let dirHandle: Awaited<ReturnType<typeof open>>
  try {
    dirHandle = await open(targetDir, openFlags)
  } catch (error) {
    const code = errnoCodeOrUnknown(error)
    if (code === 'ENOENT' && options?.allowMissing) {
      throw error
    }
    if (code === 'ELOOP' || code === 'EMLINK' || code === 'ENOTDIR' || code === 'ENOENT') {
      throw new Error('bot_home_symlink_escape')
    }
    throw error
  }
  try {
    const [dirStat, verified] = await Promise.all([
      dirHandle.stat(),
      verifyRealDirectoryIdentity(targetDir, realRoot)
    ])
    if (!dirStat.isDirectory() || dirStat.dev !== verified.dev || dirStat.ino !== verified.ino) {
      throw new Error('bot_home_symlink_escape')
    }
    const result = await fn(await resolveKernelPinnedDirPath(dirHandle.fd, dirStat))
    if (options?.syncAfter) {
      await dirHandle.sync().catch(() => {})
    }
    return result
  } finally {
    await dirHandle.close().catch(() => {})
  }
}
