import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  journalDatabasePath,
  journalDomainDatabasePath
} from '../../../native-chat/agent-session-journal/database/journal-host-database'

/** Non-blocking existence check so async callers skip spawning journal workers on empty profiles.
 *  Lives apart from the record-store slot so the host-refusal gate can use it without an import cycle. */
export async function hasPersistedStructuredAgentSessionDatabaseFile(
  stateDirectory: string
): Promise<boolean> {
  for (const candidate of [
    journalDomainDatabasePath(stateDirectory),
    journalDatabasePath(stateDirectory)
  ]) {
    try {
      // Not following a link: one whose target is missing still says this profile has chats.
      await lstat(candidate)
      return true
    } catch {
      // Absent file; check the next candidate.
    }
  }
  return false
}

/** Only a conclusive absence may suppress opening a saved journal. */
export async function hasStartupJournalFiles(stateDirectory: string): Promise<boolean> {
  for (const candidate of [
    journalDomainDatabasePath(stateDirectory),
    journalDatabasePath(stateDirectory),
    join(stateDirectory, 'agent-session-journal.json'),
    join(stateDirectory, 'agent-session-journal.jsonl')
  ]) {
    try {
      await lstat(candidate)
      return true
    } catch (error) {
      if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'ENOENT') {
        return true
      }
    }
  }
  return false
}
