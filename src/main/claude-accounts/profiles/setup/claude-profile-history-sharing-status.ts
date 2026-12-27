import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { isLinkedDirectory, MERGE_PENDING_SUFFIX } from '../../../filesystem/merged-directory-link'

const CONVERSATION_DIRS = ['projects', 'transcripts'] as const

async function countFiles(directory: string): Promise<number> {
  let files = 0
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    files += entry.isDirectory() ? await countFiles(join(directory, entry.name)) : 1
  }
  return files
}

/** Files before subfolders: one readable conversation answers even beside an unreadable folder. */
async function holdsFiles(directory: string): Promise<boolean> {
  const entries = await readdir(directory, { withFileTypes: true })
  if (entries.some((entry) => !entry.isDirectory())) {
    return true
  }
  for (const entry of entries) {
    if (await holdsFiles(join(directory, entry.name))) {
      return true
    }
  }
  return false
}

/** Folders in the profile where conversations wait after a transfer could not take them. */
async function setAsideFolders(profileHome: string): Promise<string[]> {
  return (await readdir(profileHome, { withFileTypes: true }))
    .filter(
      (entry) =>
        entry.isDirectory() &&
        entry.name.endsWith(MERGE_PENDING_SUFFIX) &&
        CONVERSATION_DIRS.some((name) => entry.name.startsWith(`${name}.`))
    )
    .map((entry) => join(profileHome, entry.name))
}

/** Conversation files only this account holds; a drop across a failed share means some moved. */
export async function countUnsharedClaudeConversations(profileHome: string): Promise<number> {
  const own = (await readdir(profileHome, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && CONVERSATION_DIRS.some((name) => name === entry.name))
    .map((entry) => join(profileHome, entry.name))
  let files = 0
  for (const folder of [...own, ...(await setAsideFolders(profileHome))]) {
    files += await countFiles(folder)
  }
  return files
}

/** Reads from disk what sharing an account's history achieved: setup is best effort, so it ends
 *  prepared even when conversations could not join System default's. */
export async function readClaudeHistorySharingStatus(
  profileHome: string,
  systemDefaultHome: string
): Promise<'shared' | 'partly-shared' | 'not-shared'> {
  for (const name of CONVERSATION_DIRS) {
    if (!(await isLinkedDirectory(join(profileHome, name), join(systemDefaultHome, name)))) {
      return 'not-shared'
    }
  }
  for (const folder of await setAsideFolders(profileHome)) {
    if (await holdsFiles(folder)) {
      return 'partly-shared'
    }
  }
  return 'shared'
}
