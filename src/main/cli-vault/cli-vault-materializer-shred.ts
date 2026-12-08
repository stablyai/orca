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
import {
  clearPendingCleanupDir,
  markPendingCleanupDir,
  secureDeleteHostCredentialFiles,
  type ApprovedBaseIdentity
} from './cli-vault-materializer-cleanup'

export { secureDeleteHostCredentialFiles }
import {
  isErrnoCode,
  isPathWithinBase,
  isSafeSingleEntryName,
  openVerifiedSubdirectory,
  type PinnedDirectory
} from './cli-vault-materializer-io'

export type ShredDirectoryResult = {
  removed: boolean
  dirPath: string
  error?: string
}

export type ZeroAndRemoveResult = {
  removed: boolean
  zeroed: boolean
  skippedZeroReason?: 'hard-linked' | 'symlink' | 'too-large'
}

export type SecureDeleteResult = {
  removedAll: boolean
  remainingPaths: string[]
  /** Files unlinked without zeroing (e.g. hard links) or symlinked roots whose target remains. */
  unwipedPaths: string[]
  symlinkedRoot?: boolean
}

/**
 * Overwrites regular single-link files with zeroes and unlinks them relative to a verified
 * pinned parent directory. Hard-linked files are unlinked without zeroing to avoid corrupting
 * other links, and that limitation is reported via `skippedZeroReason`.
 */
async function zeroAndRemoveInPinnedDir(
  pinnedDir: PinnedDirectory,
  entryName: string
): Promise<ZeroAndRemoveResult> {
  if (!isSafeSingleEntryName(entryName) || !(await pinnedDir.verifyStillBound())) {
    return { removed: false, zeroed: false }
  }
  const target = path.join(pinnedDir.accessDir, entryName)
  let info
  try {
    info = await lstat(target)
  } catch (error) {
    return { removed: isErrnoCode(error, 'ENOENT'), zeroed: true }
  }
  if (info.isSymbolicLink()) {
    try {
      if (!(await pinnedDir.verifyStillBound())) {
        return { removed: false, zeroed: false }
      }
      await unlink(target)
      return { removed: true, zeroed: false, skippedZeroReason: 'symlink' }
    } catch (error) {
      return { removed: isErrnoCode(error, 'ENOENT'), zeroed: false, skippedZeroReason: 'symlink' }
    }
  }

  let zeroed = false
  let skippedZeroReason: ZeroAndRemoveResult['skippedZeroReason']
  if (info.isFile() && info.size > CLI_VAULT_MAX_FILE_BYTES) {
    skippedZeroReason = 'too-large'
  } else if (info.isFile()) {
    try {
      const flags =
        fsConstants.O_RDWR | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0)
      const handle = await open(target, flags)
      try {
        const fdInfo = await handle.stat()
        if (fdInfo.isFile()) {
          if (fdInfo.nlink > 1) {
            skippedZeroReason = 'hard-linked'
          } else if (fdInfo.size > CLI_VAULT_MAX_FILE_BYTES) {
            skippedZeroReason = 'too-large'
          } else if (fdInfo.size === 0) {
            zeroed = true
          } else {
            const boundOk = await pinnedDir.verifyStillBound()
            const sameNode =
              process.platform === 'linux' ||
              fdInfo.ino <= 0 ||
              (await lstat(target)
                .then((s) => s.dev === fdInfo.dev && s.ino === fdInfo.ino)
                .catch(() => false))
            if (!boundOk || !sameNode) {
              return { removed: false, zeroed: false }
            }
            const zeros = Buffer.alloc(fdInfo.size, 0)
            let written = 0
            while (written < fdInfo.size) {
              const { bytesWritten } = await handle.write(
                zeros,
                written,
                fdInfo.size - written,
                written
              )
              if (bytesWritten <= 0) {
                throw new Error('Incomplete overwrite while zeroing credential file.')
              }
              written += bytesWritten
            }
            await handle.sync()
            zeroed = true
          }
        }
      } finally {
        await handle.close()
      }
    } catch {
      // Best-effort zeroing before unlink.
    }
  }
  try {
    if (!(await pinnedDir.verifyStillBound())) {
      return { removed: false, zeroed, skippedZeroReason }
    }
    await unlink(target)
    return { removed: true, zeroed, skippedZeroReason }
  } catch (error) {
    return { removed: isErrnoCode(error, 'ENOENT'), zeroed, skippedZeroReason }
  }
}

export async function zeroAndRemoveFile(
  filePath: string,
  allowedBaseDir: string
): Promise<ZeroAndRemoveResult> {
  if (!isPathWithinBase(filePath, allowedBaseDir)) {
    return { removed: false, zeroed: false }
  }
  let realBase: string
  try {
    realBase = await realpath(allowedBaseDir)
  } catch (error) {
    return { removed: isErrnoCode(error, 'ENOENT'), zeroed: true }
  }
  const opened = await openVerifiedSubdirectory(path.dirname(filePath), realBase)
  if (!opened.ok) {
    return { removed: false, zeroed: false }
  }
  try {
    return await zeroAndRemoveInPinnedDir(opened.dir, path.basename(filePath))
  } finally {
    await opened.dir.close()
  }
}

async function shredSubdirectory(
  dirPath: string,
  realBase: string,
  parentDir?: PinnedDirectory,
  entryName?: string
): Promise<string | null> {
  const opened = await openVerifiedSubdirectory(dirPath, realBase, parentDir, entryName)
  if (!opened.ok) {
    return opened.message
  }
  let firstError: string | null = null
  try {
    const entries = await readdir(opened.dir.accessDir, { withFileTypes: true })
    for (const entry of entries) {
      if (!isSafeSingleEntryName(entry.name)) {
        continue
      }
      const childTarget = path.join(opened.dir.accessDir, entry.name)
      let childInfo
      try {
        childInfo = await lstat(childTarget)
      } catch (error) {
        if (!isErrnoCode(error, 'ENOENT')) {
          firstError ??= String(error)
        }
        continue
      }
      if (childInfo.isSymbolicLink()) {
        if (await opened.dir.verifyStillBound()) {
          await unlink(childTarget).catch((err) => {
            if (!isErrnoCode(err, 'ENOENT')) {
              firstError ??= String(err)
            }
          })
        } else {
          firstError ??= `Directory changed during cleanup of ${entry.name}`
        }
      } else if (childInfo.isDirectory()) {
        const subErr = await shredSubdirectory(childTarget, realBase, opened.dir, entry.name)
        if (subErr) {
          firstError ??= subErr
        }
      } else {
        const res = await zeroAndRemoveInPinnedDir(opened.dir, entry.name)
        if (!res.removed) {
          firstError ??= `Could not remove credential file ${entry.name}`
        }
      }
    }
  } catch (error) {
    firstError ??= String(error)
  } finally {
    await opened.dir.close()
  }
  try {
    if (parentDir && entryName) {
      if (await parentDir.verifyStillBound()) {
        await rmdir(path.join(parentDir.accessDir, entryName))
      } else {
        firstError ??= `Parent directory changed before removing ${entryName}`
      }
    } else {
      const parentReal = await realpath(path.dirname(opened.dir.realDir)).catch(() => null)
      const parentPin = parentReal
        ? await openVerifiedSubdirectory(parentReal, parentReal)
        : { ok: false as const, message: 'Could not verify parent directory.' }
      if (!parentPin.ok) {
        firstError ??= parentPin.message
      } else {
        try {
          const leaf = path.join(parentPin.dir.accessDir, path.basename(opened.dir.realDir))
          const postInfo = await lstat(leaf)
          if (postInfo.isDirectory() && !postInfo.isSymbolicLink()) {
            await rmdir(leaf)
          }
        } finally {
          await parentPin.dir.close()
        }
      }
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
  allowedBaseDir: string,
  expectedBaseIdentity?: ApprovedBaseIdentity
): Promise<ShredDirectoryResult> {
  if (!isPathWithinBase(dirPath, allowedBaseDir)) {
    clearPendingCleanupDir(dirPath)
    return { removed: false, dirPath, error: 'Cleanup path escapes allowed base directory.' }
  }
  let realBase: string
  let baseIdentity: ApprovedBaseIdentity
  try {
    realBase = await realpath(allowedBaseDir)
    const baseStat = await lstat(realBase)
    baseIdentity = { realBase, dev: baseStat.dev, ino: baseStat.ino }
  } catch (error) {
    if (isErrnoCode(error, 'ENOENT')) {
      clearPendingCleanupDir(dirPath)
      return { removed: true, dirPath }
    }
    markPendingCleanupDir(dirPath, allowedBaseDir, expectedBaseIdentity ?? null)
    return { removed: false, dirPath, error: String(error) }
  }
  if (
    expectedBaseIdentity &&
    (baseIdentity.realBase !== expectedBaseIdentity.realBase ||
      (expectedBaseIdentity.ino > 0 &&
        (baseIdentity.dev !== expectedBaseIdentity.dev ||
          baseIdentity.ino !== expectedBaseIdentity.ino)))
  ) {
    clearPendingCleanupDir(dirPath)
    return { removed: false, dirPath, error: 'Cleanup base directory identity changed.' }
  }
  const shredErr = await shredSubdirectory(dirPath, realBase)
  try {
    await lstat(dirPath)
    markPendingCleanupDir(dirPath, allowedBaseDir, expectedBaseIdentity ?? baseIdentity)
    return {
      removed: false,
      dirPath,
      error: shredErr ?? 'Ephemeral credential directory still exists after cleanup.'
    }
  } catch (error) {
    if (isErrnoCode(error, 'ENOENT')) {
      clearPendingCleanupDir(dirPath)
      return { removed: true, dirPath }
    }
    markPendingCleanupDir(dirPath, allowedBaseDir, expectedBaseIdentity ?? baseIdentity)
    return { removed: false, dirPath, error: shredErr ?? String(error) }
  }
}
