import SyncDatabase from '../../sqlite/sync-database'
import { readRecord, readString } from '../../codex/app-server/codex-item-field-readers'
import {
  findNewestCodexStateDbPath,
  resolveCodexSqliteHome
} from '../../codex/history/index/codex-state-db'
import type { CodexRolloutPathResult } from '../codex-rollout-path-result'

export function readCodexRolloutPath(
  codexHome: string,
  threadId: string,
  sqliteHomeEnv: string | null
): CodexRolloutPathResult {
  const path = findNewestCodexStateDbPath(resolveCodexSqliteHome(codexHome, sqliteHomeEnv))
  if (!path) {
    return { path: null }
  }
  const db = new SyncDatabase(path, { readonly: true, fileMustExist: true, timeout: 250 })
  try {
    return {
      path: readString(
        readRecord(db.prepare('SELECT rollout_path FROM threads WHERE id=?').get(threadId)),
        'rollout_path'
      )
    }
  } finally {
    db.close()
  }
}
