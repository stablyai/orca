import Database from '../sqlite/sync-database'
import { isWslUncPath } from '../../shared/file-access/wsl-paths'
import { parseCopilotUsageRow } from './copilot-usage-row-parsing'
import { iterateCopilotUsageRows } from './copilot-usage-row-queries'
import type { CopilotUsageParsedEvent } from './types'

/** Copilot CLI writes the ledger while it runs; wait briefly on its write lock instead of failing. */
export const COPILOT_SQLITE_BUSY_TIMEOUT_MS = 5_000

/** WSL-share locks fail even when idle; waiting wastes the isolate deadline on a UNC path. */
export function copilotSqliteBusyTimeoutMs(dbPath: string): number {
  return isWslUncPath(dbPath) ? 0 : COPILOT_SQLITE_BUSY_TIMEOUT_MS
}

/** Synchronous read used on the host and inside the WSL SQLite helper process. */
export function readCopilotSessionStoreParsedEventsFromDatabase(
  dbPath: string
): CopilotUsageParsedEvent[] {
  const db = new Database(dbPath, {
    readonly: true,
    fileMustExist: true,
    timeout: copilotSqliteBusyTimeoutMs(dbPath)
  })
  try {
    db.pragma('query_only = ON')
    const events: CopilotUsageParsedEvent[] = []
    for (const row of iterateCopilotUsageRows(db)) {
      const parsed = parseCopilotUsageRow(row)
      if (parsed) {
        events.push(parsed)
      }
    }
    return events
  } finally {
    db.close()
  }
}
