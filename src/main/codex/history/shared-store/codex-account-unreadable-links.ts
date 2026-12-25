import { mkdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { lstatIfPresent, removeDirectoryLink } from '../../../filesystem/merged-directory-link'
import { parseCodexRolloutThreadId } from '../rollouts/codex-rollout-thread-id'
import { HISTORY_DIRECTORIES } from './codex-account-history-fastpath'
import { readEntries, regularFiles } from './codex-account-history-folder-listing'
import { namesStoreFolder } from './codex-account-memories-tree'
import { holdThreadLockFolders, WRITER_LOCKS } from './codex-thread-writer-locks'

/** A Windows link into the store that this process, and so a Codex it starts, can't go through. */
export async function isUnreadableStoreLink(
  link: string,
  storeHome: string,
  name: string
): Promise<boolean> {
  if (!(await lstatIfPresent(link))?.isSymbolicLink()) {
    return false
  }
  try {
    await stat(link)
    return false
  } catch (error) {
    return !isDefinitiveAbsence(error) && (await namesStoreFolder(link, storeHome, name))
  }
}

/**
 * Swaps lock folder links for real folders. False, with the links kept, while a Codex in a session
 * that can follow them may be writing one of this home's own conversations under the store's lock.
 */
export async function replaceLockLinks(
  accountHome: string,
  storeHome: string,
  names: string[]
): Promise<boolean> {
  const ownLocks = new Set<string>()
  for (const folder of HISTORY_DIRECTORIES) {
    for await (const { path } of regularFiles(join(accountHome, folder))) {
      const threadId = parseCodexRolloutThreadId(path)?.threadId
      if (threadId) {
        ownLocks.add(`${threadId}.lock`)
      }
    }
  }
  const storeLocks = join(storeHome, WRITER_LOCKS)
  const hold = ownLocks.size > 0 ? await holdThreadLockFolders([storeLocks]) : null
  if (ownLocks.size > 0 && !hold) {
    return false
  }
  try {
    const locks = hold ? await readEntries(storeLocks) : []
    if (hold?.stillHeld() === false || locks.some(({ name }) => ownLocks.has(name.toLowerCase()))) {
      return false
    }
    for (const name of names) {
      const link = join(accountHome, name)
      await removeDirectoryLink(link)
      await mkdir(link)
    }
    return true
  } finally {
    await hold?.release()
  }
}
