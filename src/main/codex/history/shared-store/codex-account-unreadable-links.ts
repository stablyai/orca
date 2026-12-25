import { mkdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { isLinkedDirectory, removeDirectoryLink } from '../../../filesystem/merged-directory-link'
import { isSharedDirectoryName, STORE_DIRECTORIES } from './codex-account-history-fastpath'
import { readEntries } from './codex-account-history-folder-listing'
import { namesStoreFolder } from './codex-account-memories-tree'
import { holdThreadLockFolders, keepsThreadLock, WRITER_LOCKS } from './codex-thread-writer-locks'

// A store file (say the user's AGENTS.md) can be linked too, and must never become a folder.
async function isKnownStoreFolder(storeHome: string, name: string): Promise<boolean> {
  if (name === WRITER_LOCKS || STORE_DIRECTORIES.includes(name)) {
    return true
  }
  return stat(join(storeHome, name)).then(
    (entry) => entry.isDirectory(),
    () => false
  )
}

/** `unreadable`: a link into the store that this process, and so a Codex it starts, can't go through. */
export async function storeLinkState(
  accountHome: string,
  storeHome: string,
  name: string
): Promise<'linked' | 'unreadable' | null> {
  const link = join(accountHome, name)
  try {
    return (await isLinkedDirectory(link, join(storeHome, name))) ? 'linked' : null
  } catch {
    return (await namesStoreFolder(link, storeHome, name)) &&
      (await isKnownStoreFolder(storeHome, name))
      ? 'unreadable'
      : null
  }
}

/**
 * Swaps the home's unreadable store links for real folders. False, with the links kept, while any
 * thread lock is held in the store: a Codex in a session that can follow the links may hold it
 * through this home.
 */
export async function replaceUnreadableLinks(
  accountHome: string,
  storeHome: string
): Promise<boolean> {
  const links: string[] = []
  for (const { name } of await readEntries(accountHome)) {
    if (
      isSharedDirectoryName(name) &&
      (await storeLinkState(accountHome, storeHome, name)) === 'unreadable'
    ) {
      links.push(join(accountHome, name))
    }
  }
  if (links.length === 0) {
    return true
  }
  const storeLocks = join(storeHome, WRITER_LOCKS)
  await mkdir(storeLocks, { recursive: true })
  const hold = await holdThreadLockFolders([storeLocks])
  if (!hold) {
    return false
  }
  try {
    if ((await keepsThreadLock(storeLocks)) || !hold.stillHeld()) {
      return false
    }
    for (const link of links) {
      await removeDirectoryLink(link)
      await mkdir(link)
    }
    return true
  } finally {
    await hold.release()
  }
}
