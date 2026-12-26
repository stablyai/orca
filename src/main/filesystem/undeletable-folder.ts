import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { getErrorCode } from '../git/worktrees/worktree-operation-options'
import { readdirWithFileTypes } from './asar-transparent-fs'

const FOLDER_CHECK_CONCURRENCY = 32

async function canChangeEntries(folder: string): Promise<boolean> {
  try {
    await access(folder, constants.W_OK | constants.X_OK)
    return true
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
  // An empty folder needs write access to its parent only.
  if (entries.length > 0 && !(await canChangeEntries(folder))) {
    return null
  }
  return entries.filter((entry) => entry.isDirectory()).map((entry) => join(folder, entry.name))
}

/**
 * The first folder that would stop a recursive delete of `root` partway, such as one a container
 * left owned by another user. POSIX only: Windows deletes depend on open handles, not folder modes.
 */
export async function findUndeletableFolder(
  root: string,
  signal?: AbortSignal
): Promise<string | null> {
  const parent = dirname(root)
  if (!(await canChangeEntries(parent))) {
    return parent
  }
  let level = [root]
  while (level.length > 0) {
    signal?.throwIfAborted()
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
