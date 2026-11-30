import SyncDatabase from '../../sqlite/sync-database'
import {
  findNewestCodexStateDbPath,
  resolveCodexSqliteHome
} from '../../codex/history/index/codex-state-db'

export function readCodexRollout(codexHome: string, threadId: string): string {
  const filename = findNewestCodexStateDbPath(resolveCodexSqliteHome(codexHome))
  if (!filename) {
    return ''
  }
  try {
    const db = new SyncDatabase(filename, { readonly: true, fileMustExist: true })
    try {
      const row = db.prepare('SELECT rollout_path FROM threads WHERE id = ?').get(threadId)
      return typeof row?.rollout_path === 'string' ? row.rollout_path : ''
    } finally {
      db.close()
    }
  } catch {
    // Older indexes can still have a usable single-file transcript.
    return ''
  }
}
