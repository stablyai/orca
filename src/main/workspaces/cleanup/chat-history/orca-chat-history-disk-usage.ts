import { stat } from 'node:fs/promises'
import type { OrcaChatHistoryDiskUsage } from '../../../../shared/workspace-cleanup/orca-chat-history-disk-usage'
import {
  journalDatabasePath,
  journalDomainDatabasePath
} from '../../../native-chat/agent-session-journal/database/journal-host-database'

function isNotFoundError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

async function statFileBytes(filePath: string): Promise<number | null> {
  try {
    const info = await stat(filePath)
    return info.isFile() ? info.size : null
  } catch (error) {
    if (isNotFoundError(error)) {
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

/** O(1) async stat of the active chat journal and its WAL; never opens or locks SQLite. */
export async function readOrcaChatHistoryDiskUsage(
  stateDirectory: string
): Promise<OrcaChatHistoryDiskUsage> {
  const domainBytes = await measureDatabaseFiles(journalDomainDatabasePath(stateDirectory))
  if (domainBytes !== null) {
    return { bytes: domainBytes }
  }
  const legacyBytes = await measureDatabaseFiles(journalDatabasePath(stateDirectory))
  return { bytes: legacyBytes ?? 0 }
}
