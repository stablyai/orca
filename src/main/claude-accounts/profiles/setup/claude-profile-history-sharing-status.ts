import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { isLinkedDirectory, MERGE_PENDING_SUFFIX } from '../../../filesystem/merged-directory-link'

const CONVERSATION_DIRS = ['projects', 'transcripts'] as const

async function holdsFile(directory: string): Promise<boolean> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() || (await holdsFile(join(directory, entry.name)))) {
      return true
    }
  }
  return false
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
  const setAside = (await readdir(profileHome, { withFileTypes: true })).filter(
    (entry) =>
      entry.isDirectory() &&
      entry.name.endsWith(MERGE_PENDING_SUFFIX) &&
      CONVERSATION_DIRS.some((name) => entry.name.startsWith(`${name}.`))
  )
  for (const { name } of setAside) {
    if (await holdsFile(join(profileHome, name))) {
      return 'partly-shared'
    }
  }
  return 'shared'
}
