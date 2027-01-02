import { stat } from 'node:fs/promises'
import type { OrcaChatHistoryDiskUsage } from '#shared/workspace-cleanup/orca-chat-history-disk-usage'
import {
  journalDatabasePath,
  journalDomainDatabasePath
} from '../../../native-chat/agent-session-journal/database/journal-host-database'
import { isFileMissing } from '#shared/errors/errno-code'

async function statFileBytes(filePath: string): Promise<number | null> {
  try {
    const info = await stat(filePath)
    return info.isFile() ? info.size : null
  } catch (error) {
    if (isFileMissing(error)) {
      return null
    }
    throw error
  }
}

async function measureDatabaseFiles(dbPath: string): Promise<number | null> {
  const mainBytes = await statFileBytes(dbPath)
  if (mainBytes === null) {
    return null
  }
  const walBytes = (await statFileBytes(`${dbPath}-wal`)) ?? 0
  return mainBytes + walBytes
}

/** O(1) async stat of both chat journals and their WALs; never opens or locks SQLite. */
export async function readOrcaChatHistoryDiskUsage(
  stateDirectory: string
): Promise<OrcaChatHistoryDiskUsage> {
  const domainBytes = await measureDatabaseFiles(journalDomainDatabasePath(stateDirectory))
  const legacyBytes = await measureDatabaseFiles(journalDatabasePath(stateDirectory)).catch(
    (error: unknown) => {
      if (domainBytes === null) {
        throw error
      }
      return null
    }
  )
  // Saved chats are copied, not moved, so a sum would count each copied chat twice.
  return { bytes: Math.max(domainBytes ?? 0, legacyBytes ?? 0) }
}
