import { constants } from 'node:fs'
import { chmod, lstat, open, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { getErrorCode } from '../git/worktrees/worktree-operation-options'

// Why ENOTEMPTY: Bun reports it, not EACCES, when a read-only folder keeps its entries.
const READ_ONLY_FOLDER_ERROR_CODES = new Set(['EACCES', 'EPERM', 'ENOTEMPTY'])
const OWNER_ACCESS = 0o700
const FOLDER_NO_FOLLOW = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW

function withOwnerAccess(mode: number): number {
  return (mode & 0o7777) | OWNER_ACCESS
}

async function unlockUnreadableFolder(path: string): Promise<void> {
  const stats = await lstat(path)
  if (!stats.isDirectory()) {
    throw new Error('Not a folder')
  }
  await chmod(path, withOwnerAccess(stats.mode))
}

/** Rejects when the path is a link or not a folder. */
async function unlockFolder(path: string): Promise<void> {
  let handle
  try {
    handle = await open(path, FOLDER_NO_FOLLOW)
  } catch (error) {
    if (getErrorCode(error) !== 'EACCES') {
      throw error
    }
    // Why by path: a folder we can't read can't be opened, so a link swapped in here could be followed.
    return unlockUnreadableFolder(path)
  }
  try {
    const { mode } = await handle.stat()
    if ((mode & OWNER_ACCESS) !== OWNER_ACCESS) {
      await handle.chmod(withOwnerAccess(mode))
    }
  } finally {
    await handle.close()
  }
}

/** Gives the owner access to every real folder in the tree; links are not descended into. */
async function unlockFolders(root: string): Promise<void> {
  const pending = [root]
  for (let path = pending.pop(); path !== undefined; path = pending.pop()) {
    try {
      await unlockFolder(path)
      for (const entry of await readdir(path, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          pending.push(join(path, entry.name))
        }
      }
    } catch {
      // Another sweep may have removed it, or it is not ours; the final rm decides.
    }
  }
}

/** Removes a tree this user owns, even when a program left read-only folders in it. */
export async function removeTreeWithReadOnlyFolders(path: string): Promise<void> {
  try {
    await rm(path, { recursive: true, force: true })
  } catch (error) {
    const code = getErrorCode(error)
    if (process.platform === 'win32' || !code || !READ_ONLY_FOLDER_ERROR_CODES.has(code)) {
      throw error
    }
    await unlockFolders(path)
    await rm(path, { recursive: true, force: true })
  }
}
