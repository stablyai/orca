import { access } from 'node:fs/promises'
import { isENOENT } from '../../../filesystem/local-file-io/filesystem-path-containment'
import {
  journalDatabasePath,
  journalDomainDatabasePath
} from '../../../native-chat/agent-session-journal/database/journal-host-database'
import { JournalSqlReaderPool } from '../../../native-chat/agent-session-journal/journal-sql-reader-pool'

/** True only when this build can read every saved chat and none is the local project's. */
export async function savedChatsExcludeProject(
  stateDirectory: string,
  repoId: string,
  priorWorkspaceIds: readonly string[]
): Promise<boolean> {
  const current = journalDomainDatabasePath(stateDirectory)
  // An older Orca can have saved chats here that are not imported yet.
  const original = journalDatabasePath(stateDirectory)
  try {
    const files = (await fileExists(original)) ? [current, original] : [current]
    const excluded = await Promise.all(
      files.map((file) => databaseExcludesProject(file, repoId, priorWorkspaceIds))
    )
    return excluded.every(Boolean)
  } catch {
    return false
  }
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch (error) {
    if (isENOENT(error)) {
      return false
    }
    throw error
  }
}

async function databaseExcludesProject(
  file: string,
  repoId: string,
  priorWorkspaceIds: readonly string[]
): Promise<boolean> {
  const readers = new JournalSqlReaderPool(file, file)
  try {
    const result = await readers.database({
      kind: 'excludes-project-chats',
      repoId,
      priorWorkspaceIds
    })
    return result.kind === 'excludes-project-chats' && result.excludes
  } finally {
    await readers.close()
  }
}
