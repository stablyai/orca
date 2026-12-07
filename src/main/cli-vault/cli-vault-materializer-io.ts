import { access, constants as fsConstants, lstat, open, realpath, statfs } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

export {
  getPendingCliVaultCleanupDirs,
  retryPendingCliVaultCleanups,
  shredDirectory,
  zeroAndRemoveFile,
  type ShredDirectoryResult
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

export function isErrnoCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code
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

/** Opens without following symlinks or blocking on FIFOs, verifies regular file, and reads bounded bytes. */
export async function readFileBounded(
  filePath: string,
  maxBytes: number,
  allowedRealBaseDir?: string
): Promise<BoundedReadResult> {
  if (allowedRealBaseDir) {
    try {
      const realParent = await realpath(path.dirname(filePath))
      if (!isPathWithinBase(realParent, allowedRealBaseDir)) {
        return {
          ok: false,
          reason: 'read-error',
          message: `Refused credential file outside root: ${path.basename(filePath)}`
        }
      }
    } catch (error) {
      return {
        ok: false,
        reason: 'read-error',
        message: `Could not verify parent directory of ${path.basename(filePath)}: ${String(error)}`
      }
    }
  }
  const openFlags =
    fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0)
  let handle
  try {
    handle = await open(filePath, openFlags)
  } catch (error) {
    return {
      ok: false,
      reason: 'read-error',
      message: `Could not open credential file ${path.basename(filePath)}: ${String(error)}`
    }
  }
  try {
    const fdInfo = await handle.stat()
    if (!fdInfo.isFile()) {
      return {
        ok: false,
        reason: 'read-error',
        message: `Credential path ${path.basename(filePath)} is not a regular file.`
      }
    }
    if (allowedRealBaseDir && fdInfo.ino > 0) {
      const pathInfo = await lstat(filePath)
      if (pathInfo.dev !== fdInfo.dev || pathInfo.ino !== fdInfo.ino) {
        return {
          ok: false,
          reason: 'read-error',
          message: `Credential file ${path.basename(filePath)} changed during read.`
        }
      }
    }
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
          message: `Credential file ${path.basename(filePath)} exceeds maximum size of ${maxBytes} bytes.`
        }
      }
      chunks.push(buf.subarray(0, bytesRead))
    }
    return { ok: true, bytes: Buffer.concat(chunks, total) }
  } catch (error) {
    return {
      ok: false,
      reason: 'read-error',
      message: `Could not read credential file ${path.basename(filePath)}: ${String(error)}`
    }
  } finally {
    await handle.close().catch(() => undefined)
  }
}

/** Opens a directory with O_NOFOLLOW/O_DIRECTORY on POSIX and verifies it stays inside `realBase`. */
export async function openVerifiedSubdirectory(
  dirPath: string,
  realBase: string
): Promise<
  { ok: true; realDir: string; close: () => Promise<void> } | { ok: false; message: string }
> {
  let info
  try {
    info = await lstat(dirPath)
  } catch (error) {
    return { ok: false, message: `Could not inspect directory: ${String(error)}` }
  }
  if (info.isSymbolicLink() || !info.isDirectory()) {
    return {
      ok: false,
      message: `Refused non-directory or symlinked path: ${path.basename(dirPath)}`
    }
  }
  const realDir = await realpath(dirPath).catch(() => null)
  if (!realDir || !isPathWithinBase(realDir, realBase)) {
    return {
      ok: false,
      message: `Refused redirected directory outside root: ${path.basename(dirPath)}`
    }
  }
  if (process.platform === 'win32') {
    return { ok: true, realDir, close: async () => undefined }
  }
  const flags =
    fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_DIRECTORY ?? 0)
  let handle
  try {
    handle = await open(realDir, flags)
    const fdInfo = await handle.stat()
    const pathInfo = await lstat(realDir)
    if (
      !fdInfo.isDirectory() ||
      (fdInfo.ino > 0 && (fdInfo.dev !== pathInfo.dev || fdInfo.ino !== pathInfo.ino))
    ) {
      await handle.close().catch(() => undefined)
      return { ok: false, message: `Directory changed during traversal: ${path.basename(dirPath)}` }
    }
    return { ok: true, realDir, close: () => handle.close().catch(() => undefined) }
  } catch (error) {
    if (handle) {
      await handle.close().catch(() => undefined)
    }
    return { ok: false, message: `Could not open directory safely: ${String(error)}` }
  }
}
