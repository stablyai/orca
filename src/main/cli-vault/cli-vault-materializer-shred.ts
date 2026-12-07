import {
  constants as fsConstants,
  lstat,
  open,
  readdir,
  realpath,
  rmdir,
  unlink
} from 'node:fs/promises'
import path from 'node:path'
import { CLI_VAULT_MAX_FILE_BYTES } from '../../shared/cli-vault/cli-vault-types'
import { isSafeVaultRelativePath } from './cli-vault-file'
import {
  isErrnoCode,
  isPathWithinBase,
  openVerifiedSubdirectory
} from './cli-vault-materializer-io'

const pendingCleanupDirs = new Set<string>()

export type ShredDirectoryResult = {
  removed: boolean
  dirPath: string
  error?: string
}

/**
 * Overwrites regular files with zeroes before unlinking while strictly enforcing `allowedBaseDir`
 * containment for both zeroing and unlinking. Returns true when the path no longer exists.
 */
export async function zeroAndRemoveFile(
  filePath: string,
  allowedBaseDir: string
): Promise<boolean> {
  if (!isPathWithinBase(filePath, allowedBaseDir)) {
    return false
  }
  let realBase: string
  let realParent: string
  try {
    ;[realBase, realParent] = await Promise.all([
      realpath(allowedBaseDir),
      realpath(path.dirname(filePath))
    ])
  } catch (error) {
    return isErrnoCode(error, 'ENOENT')
  }
  if (!isPathWithinBase(realParent, realBase)) {
    return false
  }
  const safePath = path.join(realParent, path.basename(filePath))
  let info
  try {
    info = await lstat(safePath)
  } catch (error) {
    return isErrnoCode(error, 'ENOENT')
  }
  if (info.isSymbolicLink()) {
    try {
      if ((await realpath(path.dirname(safePath))) !== realParent) {
        return false
      }
      await unlink(safePath)
      return true
    } catch (error) {
      return isErrnoCode(error, 'ENOENT')
    }
  }
  if (info.isFile() && info.size > 0 && info.size <= CLI_VAULT_MAX_FILE_BYTES) {
    try {
      const flags =
        fsConstants.O_RDWR | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0)
      const handle = await open(safePath, flags)
      try {
        const fdInfo = await handle.stat()
        if (fdInfo.isFile() && fdInfo.size > 0 && fdInfo.size <= CLI_VAULT_MAX_FILE_BYTES) {
          await handle.write(Buffer.alloc(fdInfo.size, 0), 0, fdInfo.size, 0)
          await handle.sync()
        }
      } finally {
        await handle.close()
      }
    } catch {
      // Best-effort zeroing before unlink.
    }
  }
  try {
    if ((await realpath(path.dirname(safePath))) !== realParent) {
      return false
    }
    await unlink(safePath)
    return true
  } catch (error) {
    return isErrnoCode(error, 'ENOENT')
  }
}

async function shredSubdirectory(dirPath: string, realBase: string): Promise<string | null> {
  const opened = await openVerifiedSubdirectory(dirPath, realBase)
  if (!opened.ok) {
    return opened.message
  }
  let firstError: string | null = null
  try {
    const entries = await readdir(opened.realDir, { withFileTypes: true })
    for (const entry of entries) {
      const childPath = path.join(opened.realDir, entry.name)
      let childInfo
      try {
        childInfo = await lstat(childPath)
      } catch (error) {
        if (!isErrnoCode(error, 'ENOENT')) {
          firstError ??= String(error)
        }
        continue
      }
      if (childInfo.isSymbolicLink()) {
        await unlink(childPath).catch((err) => {
          if (!isErrnoCode(err, 'ENOENT')) {
            firstError ??= String(err)
          }
        })
      } else if (childInfo.isDirectory()) {
        const subErr = await shredSubdirectory(childPath, realBase)
        if (subErr) {
          firstError ??= subErr
        }
      } else if (!(await zeroAndRemoveFile(childPath, realBase))) {
        firstError ??= `Could not remove credential file ${entry.name}`
      }
    }
  } catch (error) {
    firstError ??= String(error)
  } finally {
    await opened.close()
  }
  try {
    const postInfo = await lstat(opened.realDir)
    if (postInfo.isDirectory() && !postInfo.isSymbolicLink()) {
      await rmdir(opened.realDir)
    }
  } catch (error) {
    if (!isErrnoCode(error, 'ENOENT')) {
      firstError ??= String(error)
    }
  }
  return firstError
}

export async function shredDirectory(
  dirPath: string,
  allowedBaseDir: string
): Promise<ShredDirectoryResult> {
  if (!isPathWithinBase(dirPath, allowedBaseDir)) {
    return { removed: false, dirPath, error: 'Cleanup path escapes allowed base directory.' }
  }
  let realBase: string
  try {
    realBase = await realpath(allowedBaseDir)
  } catch (error) {
    if (isErrnoCode(error, 'ENOENT')) {
      pendingCleanupDirs.delete(dirPath)
      return { removed: true, dirPath }
    }
    pendingCleanupDirs.add(dirPath)
    return { removed: false, dirPath, error: String(error) }
  }
  const shredErr = await shredSubdirectory(dirPath, realBase)
  try {
    await lstat(dirPath)
    pendingCleanupDirs.add(dirPath)
    return {
      removed: false,
      dirPath,
      error: shredErr ?? 'Ephemeral credential directory still exists after cleanup.'
    }
  } catch (error) {
    if (isErrnoCode(error, 'ENOENT')) {
      pendingCleanupDirs.delete(dirPath)
      return { removed: true, dirPath }
    }
    pendingCleanupDirs.add(dirPath)
    return { removed: false, dirPath, error: shredErr ?? String(error) }
  }
}

export type SecureDeleteResult = {
  removedAll: boolean
  remainingPaths: string[]
}

export async function secureDeleteHostCredentialFiles(
  rootDir: string,
  relPaths: readonly string[]
): Promise<SecureDeleteResult> {
  let info
  try {
    info = await lstat(rootDir)
  } catch (error) {
    if (isErrnoCode(error, 'ENOENT')) {
      return { removedAll: true, remainingPaths: [] }
    }
    return { removedAll: false, remainingPaths: [rootDir] }
  }
  if (info.isFile() || info.isSymbolicLink()) {
    const removed = await zeroAndRemoveFile(rootDir, path.dirname(rootDir))
    return { removedAll: removed, remainingPaths: removed ? [] : [rootDir] }
  }
  const remainingPaths: string[] = []
  for (const rel of relPaths) {
    if (!isSafeVaultRelativePath(rel)) {
      continue
    }
    const target = path.join(rootDir, ...rel.split('/'))
    if (!(await zeroAndRemoveFile(target, rootDir))) {
      remainingPaths.push(rel)
    }
  }
  return { removedAll: remainingPaths.length === 0, remainingPaths }
}

export function getPendingCliVaultCleanupDirs(): string[] {
  return [...pendingCleanupDirs]
}

export async function retryPendingCliVaultCleanups(): Promise<ShredDirectoryResult[]> {
  const results: ShredDirectoryResult[] = []
  for (const dir of Array.from(pendingCleanupDirs)) {
    results.push(await shredDirectory(dir, dir))
  }
  return results
}
