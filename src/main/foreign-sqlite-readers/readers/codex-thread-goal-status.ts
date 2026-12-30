import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { resolveCodexSqliteHome } from '../../codex/history/index/codex-state-db'
import SyncDatabase from '../../sqlite/sync-database'
import type { CodexThreadGoalStatusRead } from '../foreign-sqlite-reader-protocol'

const GOALS_DB_FILENAME = 'goals_1.sqlite'

/** Open only in a worker: reads one Codex thread's goal status from goals_1.sqlite read-only. */
export function readCodexThreadGoalStatus(
  codexHomePath: string,
  sqliteHomeEnv: string | null,
  threadId: string
): CodexThreadGoalStatusRead {
  const dbPath = join(resolveCodexSqliteHome(codexHomePath, sqliteHomeEnv), GOALS_DB_FILENAME)
  if (!existsSync(dbPath)) {
    return { status: null }
  }
  let db: SyncDatabase | null = null
  try {
    db = new SyncDatabase(dbPath, { foreignReadOnly: true, fileMustExist: true, timeout: 250 })
    const query = db.prepare('SELECT status FROM thread_goals WHERE thread_id = ? LIMIT 1')
    const lower = threadId.toLowerCase()
    const row: unknown = query.get(threadId) ?? (lower !== threadId ? query.get(lower) : undefined)
    return {
      status:
        typeof row === 'object' && row !== null && 'status' in row && typeof row.status === 'string'
          ? row.status
          : null
    }
  } catch {
    return { status: null }
  } finally {
    try {
      db?.close()
    } catch {
      // A close failure cannot change the read-only result already collected.
    }
  }
}
