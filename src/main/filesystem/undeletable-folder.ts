import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { getErrorCode } from '../git/worktrees/worktree-operation-options'
import { lstat, readdirWithFileTypes } from './asar-transparent-fs'

const FOLDER_CHECK_CONCURRENCY = 32
const STICKY_BIT = 0o1000

// In a sticky folder such as /tmp, only the owner of an entry or of the folder may delete the entry.
async function stickyBitProtects(folder: string, names: readonly string[]): Promise<boolean> {
  const uid = process.geteuid?.()
  const { mode, uid: folderOwner } = await lstat(folder)
  if (!(mode & STICKY_BIT) || uid === 0 || uid === folderOwner) {
    return false
  }
  for (const name of names) {
    if ((await lstat(join(folder, name))).uid !== uid) {
      return true
    }
  }
  return false
}

async function canDeleteEntries(folder: string, names: readonly string[]): Promise<boolean> {
  try {
    await access(folder, constants.W_OK | constants.X_OK)
    return !(await stickyBitProtects(folder, names))
  } catch (error) {
    const code = getErrorCode(error)
    // Anything else, such as a folder that just disappeared, is left for the delete itself to judge.
    return code !== 'EACCES' && code !== 'EPERM' && code !== 'EROFS'
  }
}

/** Subfolders to check next, or null when the entries of `folder` cannot be deleted. */
async function readDeletableFolder(folder: string): Promise<string[] | null> {
  let entries
  try {
    entries = await readdirWithFileTypes(folder)
  } catch (error) {
    return getErrorCode(error) === 'EACCES' ? null : []
  }
  const names = entries.map((entry) => entry.name)
  // An empty folder needs write access to its parent only.
  if (names.length > 0 && !(await canDeleteEntries(folder, names))) {
    return null
  }
  return entries.filter((entry) => entry.isDirectory()).map((entry) => join(folder, entry.name))
}

/**
 * The first folder that would stop a recursive delete of `root` partway, such as one a container
 * left owned by another user. POSIX only: Windows deletes depend on open handles, not folder modes.
 */
async function findUndeletableFolder(root: string): Promise<string | null> {
  try {
    await lstat(root)
  } catch {
    return null
  }
  const parent = dirname(root)
  if (!(await canDeleteEntries(parent, [basename(root)]))) {
    return parent
  }
  let level = [root]
  while (level.length > 0) {
    const folders = level
    const children = await mapWithConcurrency(
      folders,
      FOLDER_CHECK_CONCURRENCY,
      readDeletableFolder
    )
    const blocked = children.indexOf(null)
    if (blocked !== -1) {
      return folders[blocked]
    }
    level = children.flatMap((names) => names ?? [])
  }
  return null
}

/** Git deletes files, `.git` and its worktree entry even when one folder stops it, so refuse first. */
export async function assertCheckoutDeletable(worktreePath: string): Promise<void> {
  // Native Windows deletes check open handles instead, and the host cannot read WSL permissions.
  if (process.platform === 'win32') {
    return
  }
  const folder = await findUndeletableFolder(worktreePath)
  if (folder) {
    throw new Error(
      `Nothing was deleted, because you do not have permission to delete what is in ${folder} (it may be owned by another user, such as a container's). Change its owner or permissions, then delete again.`
    )
  }
}
