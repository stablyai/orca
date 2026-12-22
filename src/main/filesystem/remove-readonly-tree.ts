import { chmod, lstat, readdir, rmdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'

const TRANSIENT_REMOVAL_CODES = new Set(['EBUSY', 'ENOTEMPTY', 'EPERM'])
const RETRY_DELAYS_MS = [100, 250, 500]

function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return undefined
  }
  return typeof error.code === 'string' ? error.code : undefined
}

function isMissing(error: unknown): boolean {
  return errorCode(error) === 'ENOENT'
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Remove a directory tree that may contain read-only directories.
 *
 * On POSIX, unlinking a child needs write permission on its *parent* directory.
 * Agent-produced staging trees (for example skill/test bundles materialized
 * with 0555 directories and 0444 files) therefore make `fs.rm({ recursive:
 * true })` fail with EACCES inside the read-only directory, leaving the whole
 * temp folder behind. We restore owner-write on each real directory before
 * removing its entries. Symlinks are unlinked as links and never followed.
 *
 * Every entry is re-`lstat`-ed immediately before it is acted on, so a
 * directory replaced by a symlink after the directory listing cannot be
 * descended into in the ordinary case (DT_UNKNOWN filesystems such as NFS/FUSE
 * are handled too).
 *
 * Scope: this is a cleanup helper for Orca-private temp roots (`/tmp/oacp-<uid>/…`
 * and the per-data-folder trees), created `0700` and owned by the Orca user. It
 * guarantees it never follows a symlink that is present at classification
 * time (links left by a finished agent are removed as links). Removal runs
 * after the agent connection exits or at the next startup wipe before a new
 * run, so there is no active writer for these trees. It is not a
 * kernel-level defence against an active same-uid adversarial writer racing
 * the traversal; Node's public fs API has no descriptor-relative (`*at`)
 * deletion, and such a writer already owns the tree and the Orca process.
 *
 * Missing paths resolve, matching `rm({ force: true })`; a tree removed by a
 * concurrent Orca sweeper is treated as success. Transient Windows lock errors
 * get a bounded whole-pass retry; a partial pass is safe to repeat.
 */
export async function removeReadonlyTree(targetPath: string): Promise<void> {
  let attempt = 0
  for (;;) {
    try {
      await removePath(targetPath)
      return
    } catch (error) {
      const code = errorCode(error)
      if (attempt >= RETRY_DELAYS_MS.length || !code || !TRANSIENT_REMOVAL_CODES.has(code)) {
        throw error
      }
      await delay(RETRY_DELAYS_MS[attempt]!)
      attempt += 1
    }
  }
}

async function removePath(targetPath: string): Promise<void> {
  const stats = await lstat(targetPath).catch((error: unknown) => {
    if (isMissing(error)) {
      return null
    }
    throw error
  })
  if (!stats) {
    return
  }
  await (stats.isDirectory() && !stats.isSymbolicLink()
    ? removeDirectory(targetPath)
    : // Symlink (including a symlink to a directory), file, or other non-dir node.
      removeFile(targetPath))
}

/** Unlink one file/link, restoring owner-write once for read-only nodes. */
async function removeFile(path: string): Promise<void> {
  try {
    await unlink(path)
  } catch (error) {
    if (isMissing(error)) {
      return
    }
    // Read-only files make unlink fail with EACCES on POSIX or EPERM on
    // Windows; clearing the owner-write bit/attribute and retrying helps both.
    // Never chmod through a symlink: that would change the link's target.
    if (errorCode(error) === 'EACCES' || errorCode(error) === 'EPERM') {
      const node = await lstat(path).catch(() => null)
      if (node && !node.isSymbolicLink()) {
        await chmod(path, 0o600).catch(() => {})
      }
      await unlink(path).catch((retryError: unknown) => {
        if (!isMissing(retryError)) {
          throw retryError
        }
      })
      return
    }
    throw error
  }
}

async function removeDirectory(directory: string): Promise<void> {
  // Re-check the root itself: it may have been replaced by a symlink after the
  // parent listing classified it as a directory.
  const stats = await lstat(directory).catch((error: unknown) => {
    if (isMissing(error)) {
      return null
    }
    throw error
  })
  if (!stats) {
    return
  }
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    await removeFile(directory)
    return
  }

  // Owner-write is required to unlink children; read-only staging trees are 0555.
  // 0700 is fine for private temp trees and clears the Windows read-only
  // attribute (Node maps the owner-write bit to it).
  await chmod(directory, 0o700).catch(() => {
    // If the mode cannot be changed, the subsequent unlink/rmdir surfaces the
    // real failure (or the directory was already removable).
  })

  let names: string[]
  try {
    names = await readdir(directory)
  } catch (error) {
    // A concurrent sweeper may have removed the directory after our lstat/chmod.
    if (isMissing(error)) {
      return
    }
    throw error
  }

  // Wait for every sibling before the pass ends so a retry does not race
  // half-finished deletions; ENOENT from concurrent removal is success.
  const results = await Promise.allSettled(
    names.map(async (name) => {
      const childPath = join(directory, name)
      const child = await lstat(childPath).catch((error: unknown) => {
        if (isMissing(error)) {
          return null
        }
        throw error
      })
      if (!child) {
        return
      }
      await (child.isSymbolicLink() || !child.isDirectory()
        ? removeFile(childPath)
        : removeDirectory(childPath))
    })
  )

  const firstFailure = results.find((result): result is PromiseRejectedResult => {
    if (result.status !== 'rejected') {
      return false
    }
    return !isMissing(result.reason)
  })
  if (firstFailure) {
    throw firstFailure.reason
  }

  try {
    await rmdir(directory)
  } catch (error) {
    if (!isMissing(error)) {
      throw error
    }
    // Windows can report ENOENT from rmdir when the directory was replaced by a
    // regular file. Confirm the path is really gone before treating that as
    // success, so a replacement is not silently reported as removed. Only a
    // definitive ENOENT means gone; other probe errors must surface.
    const stillThere = await lstat(directory).catch((error: unknown) => {
      if (isMissing(error)) {
        return null
      }
      throw error
    })
    if (stillThere) {
      throw error
    }
  }
}
