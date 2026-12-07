import { existsSync } from 'node:fs'
import SyncDatabase from '../../sqlite/sync-database'
import type {
  CodexStateThreadDescendant,
  CodexStateThreadInfo
} from '../foreign-sqlite-reader-protocol'

const SPAWN_CTE =
  'WITH RECURSIVE d(id) AS (SELECT child_thread_id FROM thread_spawn_edges WHERE parent_thread_id=? ' +
  'UNION SELECT e.child_thread_id FROM thread_spawn_edges e JOIN d ON e.parent_thread_id=d.id) '

const readStr = (row: unknown, key: 'name' | 'rollout_path' | 'id'): string | null => {
  if (typeof row !== 'object' || row === null) {
    return null
  }
  if (key === 'name' && 'name' in row && typeof row.name === 'string') {
    return row.name
  }
  if (key === 'rollout_path' && 'rollout_path' in row && typeof row.rollout_path === 'string') {
    return row.rollout_path
  }
  if (key === 'id' && 'id' in row && typeof row.id === 'string') {
    return row.id
  }
  return null
}

/** Open only in a worker: reads one Codex thread's rollout_path and spawned descendants read-only. */
export function readCodexStateThreadInfo(dbPath: string, threadId: string): CodexStateThreadInfo {
  if (!existsSync(dbPath)) {
    return { ok: true, rolloutPath: null, children: [] }
  }
  let db: SyncDatabase | null = null
  try {
    db = new SyncDatabase(dbPath, { readonly: true, fileMustExist: true, timeout: 250 })
    const has = (t: string) =>
      Boolean(db!.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t))
    const hasThreads = has('threads')
    const cols = new Set(
      hasThreads
        ? db
            .prepare('PRAGMA table_info(threads)')
            .all()
            .map((r) => readStr(r, 'name'))
        : []
    )
    const tid = threadId.toLowerCase()
    const hasPath = cols.has('rollout_path')
    const exactRow = hasPath
      ? db.prepare('SELECT rollout_path FROM threads WHERE id=? LIMIT 1').get(tid)
      : undefined
    const pathRow =
      exactRow ??
      (hasPath && threadId !== tid
        ? db.prepare('SELECT rollout_path FROM threads WHERE id=? LIMIT 1').get(threadId)
        : undefined)
    const rolloutPath = readStr(pathRow, 'rollout_path')

    const rows: unknown[] = []
    if (has('thread_spawn_edges')) {
      const select = hasPath
        ? 'SELECT DISTINCT d.id AS id, t.rollout_path AS rollout_path FROM d LEFT JOIN threads t ON t.id=d.id'
        : 'SELECT DISTINCT d.id AS id, NULL AS rollout_path FROM d'
      const exactEdges = db.prepare(`${SPAWN_CTE}${select}`).all(tid)
      rows.push(
        ...(exactEdges.length > 0 || threadId === tid
          ? exactEdges
          : db.prepare(`${SPAWN_CTE}${select}`).all(threadId))
      )
    }
    if (cols.has('source')) {
      const col = hasPath ? 'rollout_path' : 'NULL AS rollout_path'
      rows.push(
        ...db
          .prepare(
            `SELECT id, ${col} FROM threads WHERE CASE WHEN json_valid(source) THEN lower(json_extract(source,'$.subagent.thread_spawn.parent_thread_id')) END = ?`
          )
          .all(tid)
      )
    }

    const byId = new Map<string, CodexStateThreadDescendant>()
    for (const row of rows) {
      const id = readStr(row, 'id')?.toLowerCase() ?? ''
      if (!id || id === tid) {
        continue
      }
      const childPath = readStr(row, 'rollout_path')
      const prev = byId.get(id)
      if (!prev || (!prev.rolloutPath && childPath)) {
        byId.set(id, { id, rolloutPath: childPath })
      }
    }
    return { ok: true, rolloutPath, children: [...byId.values()] }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  } finally {
    db?.close()
  }
}
