import type SyncDatabase from '../../sqlite/sync-database'
import { PARTIAL_FILE_CURSOR, SEARCH_FILE_OFFSET } from '../storage/session-search-file-cursor'
import type { SessionSearchSnapshotRow } from './session-search-worker-protocol'

export function readSessionSearchSnapshotRows(
  db: SyncDatabase,
  path?: string
): SessionSearchSnapshotRow[] {
  return db
    .prepare(
      `SELECT f.path, CAST(f.dev AS REAL) AS dev, CAST(f.ino AS REAL) AS ino,
    f.mtime_ms, f.size_bytes, f.state, f.fail_count, f.failed_mtime_ms, ${SEARCH_FILE_OFFSET} AS byte_offset, f.prefix_hash,
    f.session_row_id, s.agent, s.content_hash, s.content_hash_count, (s.id IS NOT NULL AND s.cwd IS NULL) AS cwd_missing,
    CASE WHEN s.agent = 'antigravity' THEN s.title END AS title
    FROM files f LEFT JOIN sessions s ON s.id=f.session_row_id
    ${path === undefined ? '' : 'WHERE f.path = ?'}`
    )
    .all(...(path === undefined ? [] : [path]))
    .map((row) => ({
      path: String(row.path),
      identity:
        typeof row.dev === 'number' && typeof row.ino === 'number'
          ? { dev: row.dev, ino: row.ino }
          : null,
      mtimeMs: Number(row.mtime_ms),
      sizeBytes: row.size_bytes === null ? null : Number(row.size_bytes),
      state: row.state === 'due' ? 'due' : row.state === 'failed' ? 'failed' : 'current',
      failCount: Number(row.fail_count),
      failedMtimeMs: row.failed_mtime_ms === null ? null : Number(row.failed_mtime_ms),
      byteOffset: row.byte_offset === PARTIAL_FILE_CURSOR ? null : Number(row.byte_offset),
      prefixHash: typeof row.prefix_hash === 'string' ? row.prefix_hash : null,
      agent: typeof row.agent === 'string' ? row.agent : null,
      sessionRowId: row.session_row_id === null ? null : Number(row.session_row_id),
      cwdMissing: Number(row.cwd_missing ?? 0) !== 0,
      title: typeof row.title === 'string' ? row.title : null,
      contentHash: {
        hash: typeof row.content_hash === 'string' ? row.content_hash : null,
        count: Number(row.content_hash_count ?? 0)
      }
    }))
}
