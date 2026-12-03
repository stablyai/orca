import { copyForeignSqliteSnapshot } from '../../sqlite/foreign-sqlite-snapshot'
import SyncDatabase from '../../sqlite/sync-database'
import type { CodexThreadRolloutLookup } from '../foreign-sqlite-reader-protocol'

const MAX_SNAPSHOT_BYTES = 128 * 1024 * 1024

export function readCodexThreadRolloutSnapshot(input: CodexThreadRolloutLookup): string | null {
  try {
    if (
      !copyForeignSqliteSnapshot(input.dbPath, input.snapshotPath, {
        attempts: 2,
        maxBytes: MAX_SNAPSHOT_BYTES
      })
    ) {
      return null
    }
    const db = new SyncDatabase(input.snapshotPath, {
      readonly: true,
      fileMustExist: true,
      timeout: 0
    })
    try {
      const row = db.prepare('SELECT rollout_path FROM threads WHERE id = ?').get(input.threadId)
      return typeof row?.rollout_path === 'string' ? row.rollout_path : null
    } finally {
      db.close()
    }
  } catch {
    return null
  }
}
