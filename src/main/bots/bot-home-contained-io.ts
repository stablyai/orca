import { constants as fsConstants } from 'node:fs'
import { lstat, open, readdir, rmdir, unlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { errnoCodeOrUnknown } from '../../shared/errors/errno-code'
import { relativePathInsideRoot } from '../../shared/file-access/cross-platform-path'
import { loadWindowsSecurityAsync } from '../../shared/secure-storage/windows-security-addon'
import { resolvePhysicalPathUnderRoot, resolvePhysicalRoot } from './bot-home-physical-containment'
import {
  isInvalidOrReparseWin32Code,
  isMissingWin32Code,
  resolveKernelPinnedDirPath,
  withPinnedRealDirectory
} from './bot-home-pinned-directory'

const BOT_CONTAINED_READ_MAX_BYTES = 64 * 1024 * 1024

async function readBytesFromPinnedDir(pinnedDir: string, leafName: string): Promise<Buffer | null> {
  const targetInPinned = join(pinnedDir, leafName)
  if (process.platform === 'win32') {
    const security = await loadWindowsSecurityAsync()
    if ('error' in security) {
      throw new Error('bot_home_symlink_escape')
    }
    try {
      const read = security.addon.readFileWithDacl(targetInPinned, BOT_CONTAINED_READ_MAX_BYTES)
      return read ? Buffer.from(read.data) : null
    } catch (error) {
      const win32Code =
        error instanceof Error && 'win32Code' in error && typeof error.win32Code === 'number'
          ? error.win32Code
          : undefined
      const message = error instanceof Error ? error.message : String(error)
      if (win32Code === 223 || message.includes('Win32 error 223')) {
        throw new Error('bot_home_file_too_large')
      }
      if (isInvalidOrReparseWin32Code(error) || message.includes('Win32 error 13')) {
        throw new Error('bot_home_symlink_escape')
      }
      throw error
    }
  }

  const flags = fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0) | (fsConstants.O_NOFOLLOW ?? 0)
  let handle: Awaited<ReturnType<typeof open>>
  try {
    handle = await open(targetInPinned, flags)
  } catch (error) {
    const code = errnoCodeOrUnknown(error)
    if (code === 'ENOENT') {
      return null
    }
    if (code === 'ELOOP' || code === 'EMLINK' || code === 'EISDIR' || code === 'ENOTDIR') {
      throw new Error('bot_home_symlink_escape')
    }
    throw error
  }
  try {
    const fileStat = await handle.stat()
    if (!fileStat.isFile()) {
      throw new Error('bot_home_symlink_escape')
    }
    if (fileStat.size > BOT_CONTAINED_READ_MAX_BYTES) {
      throw new Error('bot_home_file_too_large')
    }
    return await handle.readFile()
  } finally {
    await handle.close().catch(() => {})
  }
}

export async function readContainedRegularFileBytes(
  filePath: string,
  rootPath?: string
): Promise<Buffer | null> {
  const effectiveRoot = rootPath ?? dirname(filePath)
  const realFilePath = await resolvePhysicalPathUnderRoot(effectiveRoot, filePath)
  try {
    return await withPinnedRealDirectory(
      dirname(realFilePath),
      effectiveRoot,
      (pinnedDir) => readBytesFromPinnedDir(pinnedDir, basename(realFilePath)),
      { createIfMissing: false, allowMissing: true }
    )
  } catch (error) {
    if (errnoCodeOrUnknown(error) === 'ENOENT') {
      return null
    }
    throw error
  }
}

/** Reads a UTF-8 regular file through a handle-pinned parent directory and `O_NOFOLLOW` file handle. */
export async function readContainedRegularFileText(
  filePath: string,
  rootPath?: string
): Promise<string | null> {
  const bytes = await readContainedRegularFileBytes(filePath, rootPath)
  return bytes === null ? null : bytes.toString('utf8')
}

export async function listContainedDirectoryNames(
  dirPath: string,
  rootPath?: string
): Promise<string[]> {
  try {
    return await withPinnedRealDirectory(dirPath, rootPath, (pinnedDir) => readdir(pinnedDir), {
      createIfMissing: false,
      allowMissing: true
    })
  } catch (error) {
    if (errnoCodeOrUnknown(error) === 'ENOENT') {
      return []
    }
    throw error
  }
}

export async function statContainedRegularFile(
  filePath: string,
  rootPath?: string
): Promise<{ size: number; mtimeMs: number } | null> {
  const effectiveRoot = rootPath ?? dirname(filePath)
  const realFilePath = await resolvePhysicalPathUnderRoot(effectiveRoot, filePath)
  try {
    return await withPinnedRealDirectory(
      dirname(realFilePath),
      effectiveRoot,
      async (pinnedDir) => {
        const entry = await lstat(join(pinnedDir, basename(realFilePath)))
        if (entry.isSymbolicLink()) {
          throw new Error('bot_home_symlink_escape')
        }
        return entry.isFile() ? { size: entry.size, mtimeMs: entry.mtimeMs } : null
      },
      { createIfMissing: false, allowMissing: true }
    )
  } catch (error) {
    if (errnoCodeOrUnknown(error) === 'ENOENT') {
      return null
    }
    throw error
  }
}

async function unlinkOrRemoveLinkEntry(childPath: string, isSymbolicLink: boolean): Promise<void> {
  try {
    await unlink(childPath)
  } catch (error) {
    const code = errnoCodeOrUnknown(error)
    if (code === 'ENOENT') {
      return
    }
    if (isSymbolicLink && (code === 'EPERM' || code === 'EISDIR' || code === 'EACCES')) {
      await rmdir(childPath).catch((rmdirErr) => {
        if (errnoCodeOrUnknown(rmdirErr) !== 'ENOENT') {
          throw rmdirErr
        }
      })
      return
    }
    throw error
  }
}

async function withPinnedChildDirectory<T>(
  childInPinnedParent: string,
  fn: (pinnedChildDir: string) => Promise<T>
): Promise<T> {
  if (process.platform === 'win32') {
    const security = await loadWindowsSecurityAsync()
    if ('error' in security || !security.addon.hasNativeExport('openPinnedDirectory')) {
      throw new Error('bot_home_symlink_escape')
    }
    const pinned = security.addon.openPinnedDirectory(childInPinnedParent)
    try {
      return await fn(pinned.finalPath)
    } finally {
      pinned.close()
    }
  }
  const openFlags =
    fsConstants.O_RDONLY | (fsConstants.O_DIRECTORY ?? 0) | (fsConstants.O_NOFOLLOW ?? 0)
  const handle = await open(childInPinnedParent, openFlags)
  try {
    const dirStat = await handle.stat()
    if (!dirStat.isDirectory()) {
      throw new Error('bot_home_symlink_escape')
    }
    return await fn(await resolveKernelPinnedDirPath(handle.fd, dirStat))
  } finally {
    await handle.close().catch(() => {})
  }
}

async function emptyPinnedDirectory(pinnedDir: string): Promise<void> {
  for (const name of await readdir(pinnedDir)) {
    const childPath = join(pinnedDir, name)
    let entry: Awaited<ReturnType<typeof lstat>>
    try {
      entry = await lstat(childPath)
    } catch (error) {
      if (errnoCodeOrUnknown(error) === 'ENOENT') {
        continue
      }
      throw error
    }
    if (entry.isSymbolicLink()) {
      await unlinkOrRemoveLinkEntry(childPath, true)
      continue
    }
    if (entry.isDirectory()) {
      try {
        await withPinnedChildDirectory(childPath, emptyPinnedDirectory)
      } catch (error) {
        if (errnoCodeOrUnknown(error) === 'ENOENT' || isMissingWin32Code(error)) {
          continue
        }
        throw error
      }
      await rmdir(childPath).catch((error) => {
        if (errnoCodeOrUnknown(error) !== 'ENOENT') {
          throw error
        }
      })
      continue
    }
    await unlinkOrRemoveLinkEntry(childPath, false)
  }
}

export async function removeContainedTree(targetPath: string, rootPath?: string): Promise<void> {
  const realTarget =
    rootPath !== undefined ? await resolvePhysicalPathUnderRoot(rootPath, targetPath) : targetPath
  const parent = dirname(realTarget)
  if (parent === realTarget) {
    throw new Error('bot_home_outside_root')
  }
  const realRoot = rootPath !== undefined ? await resolvePhysicalRoot(rootPath) : undefined
  const parentRoot =
    realRoot !== undefined && relativePathInsideRoot(realRoot, parent) !== null
      ? realRoot
      : undefined
  try {
    await withPinnedRealDirectory(
      parent,
      parentRoot,
      async (pinnedParent) => {
        const targetInPinned = join(pinnedParent, basename(realTarget))
        let entry: Awaited<ReturnType<typeof lstat>>
        try {
          entry = await lstat(targetInPinned)
        } catch (error) {
          if (errnoCodeOrUnknown(error) === 'ENOENT') {
            return
          }
          throw error
        }
        if (entry.isSymbolicLink()) {
          throw new Error('bot_home_symlink_escape')
        }
        if (entry.isDirectory()) {
          await withPinnedChildDirectory(targetInPinned, emptyPinnedDirectory)
          await rmdir(targetInPinned).catch((error) => {
            if (errnoCodeOrUnknown(error) !== 'ENOENT') {
              throw error
            }
          })
          return
        }
        await unlinkOrRemoveLinkEntry(targetInPinned, false)
      },
      { createIfMissing: false, allowMissing: true, syncAfter: true }
    )
  } catch (error) {
    if (errnoCodeOrUnknown(error) === 'ENOENT') {
      return
    }
    throw error
  }
}
