import { getErrorCode } from '../git/worktrees/worktree-operation-options'
import { join } from 'node:path'
import { readdirWithFileTypes, rename } from './asar-transparent-fs'

/** Fails with EBUSY, before anything is deleted, if a program holds an entry Windows could not delete. */
export async function assertNothingHeldOnWindows(
  root: string,
  signal?: AbortSignal
): Promise<void> {
  if (process.platform !== 'win32' || !(await hasOpenEntries(root))) {
    return
  }
  const folders = [root]
  for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
    // An unreadable folder is left for the deletion itself to report.
    for (const entry of await readdirWithFileTypes(folder).catch(() => [])) {
      signal?.throwIfAborted()
      const path = join(folder, entry.name)
      if ((await hasOpenEntries(path)) && entry.isDirectory()) {
        folders.push(path)
      }
    }
  }
}

/** A same-name rename needs delete access: EBUSY if the entry itself is held, EPERM if a folder has open files inside. */
async function hasOpenEntries(path: string): Promise<boolean> {
  try {
    await rename(path, path)
    return false
  } catch (error) {
    if (getErrorCode(error) === 'EBUSY') {
      throw error
    }
    return true
  }
}
