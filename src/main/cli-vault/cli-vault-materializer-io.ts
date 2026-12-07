import {
  access,
  constants as fsConstants,
  lstat,
  open,
  readdir,
  realpath,
  rm
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { CLI_VAULT_MAX_FILE_BYTES } from '../../shared/cli-vault/cli-vault-types'

const READ_CHUNK_BYTES = 64 * 1024

export type BoundedReadResult =
  | { ok: true; bytes: Buffer }
  | { ok: false; reason: 'too-large' | 'read-error'; message: string }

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

/** Uses RAM-backed `/dev/shm` on Linux when writable so decrypted CLI credentials never hit disk. */
export async function chooseEphemeralBaseDir(): Promise<string> {
  if (process.platform === 'linux') {
    try {
      await access('/dev/shm', fsConstants.W_OK | fsConstants.X_OK)
      return '/dev/shm'
    } catch {
      // Fall back to os.tmpdir().
    }
  }
  return os.tmpdir()
}

/** Reads at most `maxBytes + 1` bytes from an opened file so oversized/growing files never blow memory. */
export async function readFileBounded(
  filePath: string,
  maxBytes: number
): Promise<BoundedReadResult> {
  const openFlags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0)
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

/**
 * Overwrites regular files with zeroes before unlinking while never following symlinks or escaping
 * `allowedBaseDir`. Returns true when the path no longer exists on disk.
 */
export async function zeroAndRemoveFile(
  filePath: string,
  allowedBaseDir: string
): Promise<boolean> {
  if (!isPathWithinBase(filePath, allowedBaseDir)) {
    return false
  }
  let info
  try {
    info = await lstat(filePath)
  } catch (error) {
    return isErrnoCode(error, 'ENOENT')
  }

  if (info.isSymbolicLink()) {
    try {
      await rm(filePath, { force: true })
      return true
    } catch {
      return false
    }
  }

  if (info.isFile() && info.size > 0 && info.size <= CLI_VAULT_MAX_FILE_BYTES) {
    try {
      const [realBase, realParent] = await Promise.all([
        realpath(allowedBaseDir),
        realpath(path.dirname(filePath))
      ])
      if (isPathWithinBase(realParent, realBase)) {
        const flags = fsConstants.O_RDWR | (fsConstants.O_NOFOLLOW ?? 0)
        const handle = await open(filePath, flags)
        try {
          const fdInfo = await handle.stat()
          if (fdInfo.isFile() && fdInfo.size > 0 && fdInfo.size <= CLI_VAULT_MAX_FILE_BYTES) {
            await handle.write(Buffer.alloc(fdInfo.size, 0), 0, fdInfo.size, 0)
            await handle.sync()
          }
        } finally {
          await handle.close()
        }
      }
    } catch {
      // Best-effort zeroing before unlink.
    }
  }

  try {
    await rm(filePath, { force: true })
    return true
  } catch {
    return false
  }
}

export async function shredDirectory(dirPath: string, allowedBaseDir: string): Promise<void> {
  if (!isPathWithinBase(dirPath, allowedBaseDir)) {
    return
  }
  try {
    const entries = await readdir(dirPath, { withFileTypes: true })
    for (const entry of entries) {
      const full = path.join(dirPath, entry.name)
      if (entry.isSymbolicLink()) {
        await rm(full, { force: true }).catch(() => undefined)
      } else if (entry.isDirectory()) {
        await shredDirectory(full, allowedBaseDir)
      } else {
        await zeroAndRemoveFile(full, allowedBaseDir)
      }
    }
  } catch {
    // Continue to rm -rf below.
  }
  await rm(dirPath, { recursive: true, force: true }).catch(() => undefined)
}
