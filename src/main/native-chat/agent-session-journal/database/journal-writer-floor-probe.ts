import { stat } from 'node:fs/promises'
import { journalDomainDatabasePath } from './journal-database-paths'
import { spawnJournalSqlReader } from '../journal-sql-reader-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../../worker-threads/worker-thread-entry-path'

export async function probeJournalRunChatWriterFloor(
  stateDirectory: string
): Promise<number | undefined | null> {
  try {
    if (!(await stat(journalDomainDatabasePath(stateDirectory))).isFile()) {
      return null
    }
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'ENOENT' ? undefined : null
  }

  const entry = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    'journal-sql-reader-entry.js'
  )
  try {
    const worker = spawnJournalSqlReader(entry, { stateDirectory })
    return await new Promise<number | undefined | null>((resolve) => {
      let floor: number | undefined | null = null
      worker.once('message', (value: unknown, release?: () => void) => {
        release?.()
        if (
          value === undefined ||
          (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
        ) {
          floor = value
        }
      })
      worker.once('error', () => {
        floor = null
      })
      worker.once('exit', (code: number) => resolve(code === 0 ? floor : null))
    })
  } catch {
    return null
  }
}
