import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { getErrorCode } from '../git/worktrees/worktree-operation-options'
import { lstat, readdirWithFileTypes, rmdir } from './asar-transparent-fs'
import { describeRemovalFailure } from './host-tree-removal-failure'

const FOLDER_CHECK_BATCH = 32

async function assertEntryRemovable(path: string): Promise<void> {
  try {
    await access(dirname(path), constants.W_OK | constants.X_OK)
  } catch (error) {
    if (getErrorCode(error) !== 'ENOENT') {
      const denied = new Error(`EACCES: permission denied, unlink '${path}'`, { cause: error })
      throw describeRemovalFailure(
        Object.assign(denied, { code: 'EACCES', path, syscall: 'unlink' })
      )
    }
  }
}

/**
 * Throws if a folder would stop a recursive delete of `root` partway, such as one a container left
 * owned by another user: Git deletes files, `.git` and its worktree entry even then.
 * Removes empty folders it cannot list, because only rmdir can tell that they are empty.
 */
export async function ensureCheckoutDeletable(root: string): Promise<void> {
  // Native Windows delete checks open handles instead, and the host cannot read WSL permissions.
  if (process.platform === 'win32') {
    return
  }
  try {
    await lstat(root)
  } catch (error) {
    if (getErrorCode(error) === 'ENOENT') {
      return
    }
    throw error
  }
  await assertEntryRemovable(root)
  const pending = [root]
  const unlistable: { folder: string; error: unknown }[] = []
  const checkFolder = async (folder: string): Promise<void> => {
    const entries = await readdirWithFileTypes(folder).catch((error: unknown) => {
      if (getErrorCode(error) === 'EACCES') {
        unlistable.push({ folder, error })
      }
      return []
    })
    // An empty folder needs write access to its parent only.
    if (entries.length > 0) {
      await assertEntryRemovable(join(folder, entries[0].name))
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        pending.push(join(folder, entry.name))
      }
    }
  }
  while (pending.length > 0) {
    await Promise.all(pending.splice(-FOLDER_CHECK_BATCH).map(checkFolder))
  }
  // Only after the whole walk, so a refusal for another folder leaves everything in place.
  for (const { folder, error } of unlistable) {
    await rmdir(folder).catch((rmdirError: unknown) => {
      if (getErrorCode(rmdirError) !== 'ENOENT') {
        throw describeRemovalFailure(error)
      }
    })
  }
}
