import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { yieldToEventLoop } from '#shared/concurrency/event-loop-yield'
import { getErrorCode } from '../git/worktrees/worktree-operation-options'
import { lstat, readdirWithFileTypes, rmdir } from './asar-transparent-fs'
import { describeRemovalFailure } from './host-tree-removal-failure'

const FOLDER_CHECK_BATCH = 32
const STICKY_BIT = 0o1000

/** Null when the entry disappeared; any other failure leaves the check open, so it must be thrown. */
async function lstatIfPresent(path: string) {
  try {
    return await lstat(path)
  } catch (error) {
    if (getErrorCode(error) === 'ENOENT') {
      return null
    }
    throw error
  }
}

// In a sticky folder such as /tmp, only the owner of an entry or of the folder may delete the entry.
async function stickyBitProtects(folder: string, names: readonly string[]): Promise<boolean> {
  const uid = process.geteuid?.()
  const parent = await lstatIfPresent(folder)
  if (!parent || !(parent.mode & STICKY_BIT) || uid === 0 || uid === parent.uid) {
    return false
  }
  for (const name of names) {
    // An entry that disappears during the check must not hide the ones after it.
    const entry = await lstatIfPresent(join(folder, name))
    if (entry && entry.uid !== uid) {
      return true
    }
  }
  return false
}

async function canDeleteEntries(folder: string, names: readonly string[]): Promise<boolean> {
  try {
    await access(folder, constants.W_OK | constants.X_OK)
  } catch (error) {
    const code = getErrorCode(error)
    // Anything else, such as a folder that just disappeared, is left for the delete itself to judge.
    return code !== 'EACCES' && code !== 'EPERM' && code !== 'EROFS'
  }
  return !(await stickyBitProtects(folder, names))
}

/** Subfolders to check next, or why `folder` may stop the delete. */
async function readDeletableFolder(folder: string): Promise<string[] | 'protected' | 'unlistable'> {
  const names: string[] = []
  const subfolders: string[] = []
  try {
    for (const entry of await readdirWithFileTypes(folder)) {
      names.push(entry.name)
      if (entry.isDirectory()) {
        subfolders.push(join(folder, entry.name))
      }
    }
  } catch (error) {
    return getErrorCode(error) === 'EACCES' ? 'unlistable' : []
  }
  // An empty folder needs write access to its parent only.
  if (names.length > 0 && !(await canDeleteEntries(folder, names))) {
    return 'protected'
  }
  return subfolders
}

// Git can delete an empty folder it cannot list, and only rmdir can tell that the folder is empty.
async function removeEmptyFolder(folder: string): Promise<void> {
  try {
    await rmdir(folder)
  } catch (error) {
    if (getErrorCode(error) !== 'ENOENT') {
      throw permissionError(folder, 'scandir')
    }
  }
}

function permissionError(path: string, syscall: 'rmdir' | 'scandir'): unknown {
  return describeRemovalFailure(
    Object.assign(new Error(`EACCES: permission denied, ${syscall} '${path}'`), {
      code: 'EACCES',
      path,
      syscall
    })
  )
}

/**
 * Throws if a folder would stop a recursive delete of `root` partway, such as one a container left
 * owned by another user. Git deletes files, `.git` and its worktree entry even then, so ask first.
 */
export async function assertCheckoutDeletable(root: string): Promise<void> {
  // Native Windows deletes check open handles instead, and the host cannot read WSL permissions.
  if (process.platform === 'win32') {
    return
  }
  if (!(await lstatIfPresent(root))) {
    return
  }
  if (!(await canDeleteEntries(dirname(root), [basename(root)]))) {
    throw permissionError(root, 'rmdir')
  }
  const pending = [root]
  const unlistable: string[] = []
  while (pending.length > 0) {
    const folders = pending.splice(-FOLDER_CHECK_BATCH)
    const children = await Promise.all(folders.map(readDeletableFolder))
    for (const [index, subfolders] of children.entries()) {
      const folder = folders[index]
      if (subfolders === 'protected' || (subfolders === 'unlistable' && folder === root)) {
        throw permissionError(folder, 'scandir')
      }
      if (subfolders === 'unlistable') {
        unlistable.push(folder)
        continue
      }
      // Spreading a folder with very many subfolders into push() can exceed the argument limit.
      for (const subfolder of subfolders) {
        pending.push(subfolder)
      }
    }
    // Large checkouts have thousands of folders; keep the main process responsive between batches.
    await yieldToEventLoop()
  }
  // Only after the whole walk, so a refusal for another folder leaves everything in place.
  for (const folder of unlistable) {
    await removeEmptyFolder(folder)
  }
}
