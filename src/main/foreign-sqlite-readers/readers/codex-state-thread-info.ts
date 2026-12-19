import { existsSync } from 'node:fs'
import SyncDatabase from '../../sqlite/sync-database'
import type {
  CodexStateThreadDescendant,
  CodexStateThreadInfo
} from '../foreign-sqlite-reader-protocol'

const SRC_PARENT_EXPR =
  "CASE WHEN json_valid(source) THEN lower(json_extract(source,'$.subagent.thread_spawn.parent_thread_id')) END"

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
export function readCodexStateThreadInfo(
  dbPath: string,
  threadId: string,
  includeChildren = true
): CodexStateThreadInfo {
  if (!existsSync(dbPath)) {
    return { ok: true, rolloutPath: null, children: [] }
  }
  let db: SyncDatabase | null = null
  try {
    db = new SyncDatabase(dbPath, { foreignReadOnly: true, fileMustExist: true, timeout: 250 })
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

    // Adoption only needs the selected path. Walking spawn edges can scan every thread's source JSON.
    if (!includeChildren) {
      return { ok: true, rolloutPath, children: [] }
    }

    const edgeTerms: string[] = []
    if (has('thread_spawn_edges')) {
      edgeTerms.push('SELECT parent_thread_id AS p, child_thread_id AS c FROM thread_spawn_edges')
    }
    if (cols.has('source')) {
      edgeTerms.push(
        `SELECT ${SRC_PARENT_EXPR} AS p, id AS c FROM threads WHERE ${SRC_PARENT_EXPR} IS NOT NULL`
      )
    }
    const selectSql = hasPath
      ? 'SELECT DISTINCT d.id AS id, t.rollout_path AS rollout_path FROM d LEFT JOIN threads t ON t.id=d.id'
      : 'SELECT DISTINCT d.id AS id, NULL AS rollout_path FROM d'
    const rows =
      edgeTerms.length > 0
        ? db
            .prepare(
              `WITH RECURSIVE edges(p, c) AS (${edgeTerms.join(' UNION ')}), d(id) AS (SELECT c FROM edges WHERE p=? UNION SELECT e.c FROM edges e JOIN d ON e.p=d.id) ${selectSql}`
            )
            .all(tid)
        : []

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
