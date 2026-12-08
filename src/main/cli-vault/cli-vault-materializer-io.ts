import {
  access,
  constants as fsConstants,
  lstat,
  open,
  realpath,
  statfs,
  type FileHandle
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

export {
  getPendingCliVaultCleanupDirs,
  retryPendingCliVaultCleanups,
  sweepOrphanedCliVaultDirs
} from './cli-vault-materializer-cleanup'
export {
  shredDirectory,
  zeroAndRemoveFile,
  type ShredDirectoryResult,
  type ZeroAndRemoveResult
} from './cli-vault-materializer-shred'

const READ_CHUNK_BYTES = 64 * 1024
const TMPFS_MAGIC = 0x01021994

export type BoundedReadResult =
  | { ok: true; bytes: Buffer }
  | { ok: false; reason: 'too-large' | 'read-error'; message: string }

export type EphemeralBaseDir = {
  dir: string
  ramBacked: boolean
}

export type PinnedDirectory = {
  realDir: string
  /** On Linux, `/proc/self/fd/<fd>` so child ops stay kernel-bound to the verified dir fd. */
  accessDir: string
  /** Re-verifies the directory path still resolves to this pinned directory inside its root. */
  verifyStillBound: () => Promise<boolean>
  close: () => Promise<void>
}

export function isErrnoCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code
}

export function isSafeSingleEntryName(name: string): boolean {
  return name.length > 0 && name !== '.' && name !== '..' && !/[/\\\0]/.test(name)
}

export function isPathWithinBase(targetPath: string, allowedBaseDir: string): boolean {
  const resolvedBase = path.resolve(allowedBaseDir)
  const resolvedTarget = path.resolve(targetPath)
  if (resolvedTarget === resolvedBase) {
    return true
  }
  const prefix = resolvedBase.endsWith(path.sep) ? resolvedBase : `${resolvedBase}${path.sep}`
  if (process.platform === 'win32') {
    return resolvedTarget.toLowerCase().startsWith(prefix.toLowerCase())
  }
  return resolvedTarget.startsWith(prefix)
}

/** Uses verified RAM-backed `/dev/shm` (tmpfs) on Linux when writable; reports disk fallback explicitly. */
export async function chooseEphemeralBaseDir(): Promise<EphemeralBaseDir> {
  if (process.platform === 'linux') {
    try {
      await access('/dev/shm', fsConstants.W_OK | fsConstants.X_OK)
      const fsInfo = await statfs('/dev/shm')
      if (fsInfo.type === TMPFS_MAGIC) {
        return { dir: '/dev/shm', ramBacked: true }
      }
    } catch {
      // Fall back to os.tmpdir() and mark as disk-backed.
    }
  }
  return { dir: os.tmpdir(), ramBacked: false }
}

async function readHandleBounded(
  handle: FileHandle,
  label: string,
  maxBytes: number
): Promise<BoundedReadResult> {
  const chunks: Buffer[] = []
  let total = 0
  while (total <= maxBytes) {
    const toRead = Math.min(READ_CHUNK_BYTES, maxBytes + 1 - total)
    const buf = Buffer.allocUnsafe(toRead)
    const { bytesRead } = await handle.read(buf, 0, toRead, null)
    if (bytesRead === 0) {
      break
    }
    total += bytesRead
    if (total > maxBytes) {
      return {
        ok: false,
        reason: 'too-large',
        message: `Credential file ${label} exceeds maximum size of ${maxBytes} bytes.`
      }
    }
    chunks.push(buf.subarray(0, bytesRead))
  }
  return { ok: true, bytes: Buffer.concat(chunks, total) }
}

async function openAndReadRegularFile(
  target: string,
  label: string,
  maxBytes: number,
  verifyAfterOpen?: (fdDev: number, fdIno: number) => Promise<string | null>
): Promise<BoundedReadResult> {
  const openFlags =
    fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0)
  let handle: FileHandle
  try {
    handle = await open(target, openFlags)
  } catch (error) {
    return { ok: false, reason: 'read-error', message: `Could not open ${label}: ${String(error)}` }
  }
  try {
    const fdInfo = await handle.stat()
    if (!fdInfo.isFile()) {
      return { ok: false, reason: 'read-error', message: `Path ${label} is not a regular file.` }
    }
    if (verifyAfterOpen) {
      const err = await verifyAfterOpen(fdInfo.dev, fdInfo.ino)
      if (err) {
        return { ok: false, reason: 'read-error', message: err }
      }
    }
    return await readHandleBounded(handle, label, maxBytes)
  } catch (error) {
    return { ok: false, reason: 'read-error', message: `Could not read ${label}: ${String(error)}` }
  } finally {
    await handle.close().catch(() => undefined)
  }
}

/** Opens a child file relative to a verified pinned parent directory without following symlinks. */
export async function readFileBoundedInDir(
  pinnedDir: PinnedDirectory,
  entryName: string,
  maxBytes: number
): Promise<BoundedReadResult> {
  if (!isSafeSingleEntryName(entryName)) {
    return { ok: false, reason: 'read-error', message: `Unsafe credential file name: ${entryName}` }
  }
  if (!(await pinnedDir.verifyStillBound())) {
    return {
      ok: false,
      reason: 'read-error',
      message: `Refused credential file outside root: ${entryName}`
    }
  }
  const target = path.join(pinnedDir.accessDir, entryName)
  return openAndReadRegularFile(
    target,
    entryName,
    maxBytes,
    process.platform === 'linux'
      ? undefined
      : async (fdDev, fdIno) => {
          if (!(await pinnedDir.verifyStillBound())) {
            return `Parent directory of ${entryName} changed during read.`
          }
          if (fdIno > 0) {
            const pathInfo = await lstat(target)
            if (pathInfo.dev !== fdDev || pathInfo.ino !== fdIno) {
              return `Credential file ${entryName} changed during read.`
            }
          }
          return null
        }
  )
}

/** Opens without following symlinks or blocking on FIFOs, verifies regular file, and reads bounded bytes. */
export async function readFileBounded(
  filePath: string,
  maxBytes: number,
  allowedRealBaseDir?: string
): Promise<BoundedReadResult> {
  if (allowedRealBaseDir) {
    const opened = await openVerifiedSubdirectory(path.dirname(filePath), allowedRealBaseDir)
    if (!opened.ok) {
      return { ok: false, reason: 'read-error', message: opened.message }
    }
    try {
      return await readFileBoundedInDir(opened.dir, path.basename(filePath), maxBytes)
    } finally {
      await opened.dir.close()
    }
  }
  return openAndReadRegularFile(filePath, path.basename(filePath), maxBytes)
}

/** Opens a directory with O_NOFOLLOW/O_DIRECTORY on POSIX and pins it inside `realBase`. */
export async function openVerifiedSubdirectory(
  dirPath: string,
  realBase: string,
  parent?: PinnedDirectory,
  entryName?: string
): Promise<{ ok: true; dir: PinnedDirectory } | { ok: false; message: string }> {
  const label = entryName ?? path.basename(dirPath)
  if (parent && (!entryName || !isSafeSingleEntryName(entryName))) {
    return { ok: false, message: `Unsafe directory entry name: ${label}` }
  }
  const openTarget = parent && entryName ? path.join(parent.accessDir, entryName) : dirPath
  if (parent && !(await parent.verifyStillBound())) {
    return { ok: false, message: `Parent directory changed during traversal: ${label}` }
  }
  if (process.platform === 'linux') {
    const flags =
      fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_DIRECTORY ?? 0)
    let handle: FileHandle | undefined
    try {
      handle = await open(openTarget, flags)
      const fdInfo = await handle.stat()
      const fdPath = `/proc/self/fd/${handle.fd}`
      const realDir = await realpath(fdPath)
      if (!fdInfo.isDirectory() || !isPathWithinBase(realDir, realBase)) {
        await handle.close().catch(() => undefined)
        return { ok: false, message: `Refused redirected directory outside root: ${label}` }
      }
      const pinned = handle
      return {
        ok: true,
        dir: {
          realDir,
          accessDir: fdPath,
          verifyStillBound: async () => true,
          close: () => pinned.close().catch(() => undefined)
        }
      }
    } catch (error) {
      if (handle) {
        await handle.close().catch(() => undefined)
      }
      return { ok: false, message: `Could not open directory safely: ${String(error)}` }
    }
  }

  let info
  try {
    info = await lstat(openTarget)
  } catch (error) {
    return { ok: false, message: `Could not inspect directory: ${String(error)}` }
  }
  if (info.isSymbolicLink() || !info.isDirectory()) {
    return { ok: false, message: `Refused non-directory or symlinked path: ${label}` }
  }
  const realDir = await realpath(openTarget).catch(() => null)
  if (!realDir || !isPathWithinBase(realDir, realBase)) {
    return { ok: false, message: `Refused redirected directory outside root: ${label}` }
  }
  if (process.platform === 'win32') {
    return {
      ok: true,
      dir: {
        realDir,
        accessDir: realDir,
        verifyStillBound: async () => {
          const cur = await realpath(realDir).catch(() => null)
          return cur !== null && cur === realDir && isPathWithinBase(cur, realBase)
        },
        close: async () => undefined
      }
    }
  }
  const flags =
    fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_DIRECTORY ?? 0)
  let handle: FileHandle | undefined
  try {
    handle = await open(realDir, flags)
    const fdInfo = await handle.stat()
    const pathInfo = await lstat(realDir)
    if (
      !fdInfo.isDirectory() ||
      (fdInfo.ino > 0 && (fdInfo.dev !== pathInfo.dev || fdInfo.ino !== pathInfo.ino))
    ) {
      await handle.close().catch(() => undefined)
      return { ok: false, message: `Directory changed during traversal: ${label}` }
    }
    const pinned = handle
    return {
      ok: true,
      dir: {
        realDir,
        accessDir: realDir,
        verifyStillBound: async () => {
          const curReal = await realpath(realDir).catch(() => null)
          if (!curReal || curReal !== realDir || !isPathWithinBase(curReal, realBase)) {
            return false
          }
          const curStat = await lstat(realDir).catch(() => null)
          return curStat !== null && curStat.dev === fdInfo.dev && curStat.ino === fdInfo.ino
        },
        close: () => pinned.close().catch(() => undefined)
      }
    }
  } catch (error) {
    if (handle) {
      await handle.close().catch(() => undefined)
    }
    return { ok: false, message: `Could not open directory safely: ${String(error)}` }
  }
}
