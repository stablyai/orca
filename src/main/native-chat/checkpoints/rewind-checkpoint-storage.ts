import type Database from '../../sqlite/sync-database'
import type { JournalSqlDatabase } from '../agent-session-journal/database/journal-sql-database'
import {
  ensureRewindCheckpointsTable,
  type RewindCheckpointEffect,
  type RewindCheckpointEffectValues,
  type RewindCheckpointRead,
  type RewindCheckpointReadValues,
  type RewindCheckpointRow,
  type RewindCheckpointStatus,
  type RewindCheckpointStorage
} from './rewind-checkpoint-schema'

export {
  ensureRewindCheckpointsTable,
  type RewindCheckpointEffect,
  type RewindCheckpointEffectValues,
  type RewindCheckpointRead,
  type RewindCheckpointReadValues,
  type RewindCheckpointRow,
  type RewindCheckpointStatus,
  type RewindCheckpointStorage
}

export function rewindCheckpointStorage(database: JournalSqlDatabase): RewindCheckpointStorage {
  return {
    get readOnly() {
      return database.readOnly
    },
    get isClosed() {
      return database.isClosed
    },
    async read<O extends RewindCheckpointRead>(
      operation: O,
      signal?: AbortSignal
    ): Promise<RewindCheckpointReadValues[O['kind']]> {
      const result = await database.readers.database(
        { kind: 'rewind-checkpoints', operation },
        signal ? { signal } : undefined
      )
      if (result.kind !== 'rewind-checkpoints') {
        throw new Error('missing rewind-checkpoint read result')
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the worker evaluates exactly this named operation.
      return result.value as RewindCheckpointReadValues[O['kind']]
    },
    async write<O extends RewindCheckpointEffect>(
      operation: O
    ): Promise<RewindCheckpointEffectValues[O['kind']]> {
      const [result] = await database.effects([{ kind: 'rewind-checkpoints', operation }])
      if (!result || typeof result !== 'object' || !('rewindCheckpoints' in result)) {
        throw new Error('missing rewind-checkpoint effect acknowledgement')
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the acknowledged effect evaluates exactly this named operation.
      return result.rewindCheckpoints as RewindCheckpointEffectValues[O['kind']]
    }
  }
}

const SELECT_COLUMNS =
  'session_id, item_id, checkpoint_ref, cwd, wsl_distro, git_common_dir, status, captured_at'

function decodeRow(raw: Record<string, unknown>): RewindCheckpointRow {
  const status = String(raw.status)
  const validStatus: RewindCheckpointStatus =
    status === 'capturing' ||
    status === 'ready' ||
    status === 'missing' ||
    status === 'error' ||
    status === 'stale' ||
    status === 'deleting'
      ? status
      : 'error'
  return {
    sessionId: String(raw.session_id),
    itemId: String(raw.item_id),
    checkpointRef: String(raw.checkpoint_ref),
    cwd: String(raw.cwd),
    wslDistro:
      raw.wsl_distro === null || raw.wsl_distro === undefined ? null : String(raw.wsl_distro),
    gitCommonDir:
      raw.git_common_dir === null || raw.git_common_dir === undefined
        ? null
        : String(raw.git_common_dir),
    status: validStatus,
    capturedAt: Number(raw.captured_at)
  }
}

function listSessionRows(db: Database.Database, sessionId: string): RewindCheckpointRow[] {
  return db
    .prepare(
      `SELECT ${SELECT_COLUMNS} FROM journal_rewind_checkpoints
       WHERE session_id=? ORDER BY captured_at DESC`
    )
    .all(sessionId)
    .map(decodeRow)
}

/** Resolve a session's checkpoint submission key -> canonical provider_item_id via the unique item index. */
function readCheckpointProviderItemId(
  db: Database.Database,
  sessionId: string,
  submissionItemId: string
): string | null {
  const row = db
    .prepare(
      `SELECT a.provider_item_id FROM journal_chat_state c
       JOIN journal_submission_attempts a INDEXED BY journal_submission_item
         ON a.session_id=c.session_id AND a.epoch=c.epoch AND a.item_id=? AND a.current=1
       WHERE c.session_id=?
       LIMIT 1`
    )
    .get(submissionItemId, sessionId)
  return row?.provider_item_id === null || row?.provider_item_id === undefined
    ? null
    : String(row.provider_item_id)
}

function lookupCheckpoint(
  db: Database.Database,
  sessionId: string,
  itemId: string
): RewindCheckpointRow | null {
  const direct = db
    .prepare(
      `SELECT ${SELECT_COLUMNS} FROM journal_rewind_checkpoints WHERE session_id=? AND item_id=?`
    )
    .get(sessionId, itemId)
  if (direct) {
    return decodeRow(direct)
  }
  // Session rows are bounded by the per-session cap; probe each via the unique submission index.
  for (const row of listSessionRows(db, sessionId)) {
    if (readCheckpointProviderItemId(db, sessionId, row.itemId) === itemId) {
      return row
    }
  }
  return null
}

function selectForPrune(
  db: Database.Database,
  sessionId: string,
  itemIds: readonly string[]
): RewindCheckpointRow[] {
  const rows = listSessionRows(db, sessionId)
  if (rows.length === 0 || itemIds.length === 0) {
    return []
  }
  const wanted = new Set(itemIds)
  const matched: RewindCheckpointRow[] = []
  for (const row of rows) {
    if (wanted.has(row.itemId)) {
      matched.push(row)
      continue
    }
    const providerItemId = readCheckpointProviderItemId(db, sessionId, row.itemId)
    if (providerItemId && wanted.has(providerItemId)) {
      matched.push(row)
    }
  }
  return matched
}

function listExcessRows(
  db: Database.Database,
  sessionId: string,
  maxReady: number,
  maxTotal: number
): RewindCheckpointRow[] {
  const rows = listSessionRows(db, sessionId)
  const excess = new Map<string, RewindCheckpointRow>()
  let readySeen = 0
  rows.forEach((row, index) => {
    if (row.status === 'ready') {
      readySeen += 1
      if (readySeen > maxReady) {
        excess.set(row.itemId, row)
      }
    }
    if (index >= maxTotal) {
      excess.set(row.itemId, row)
    }
  })
  return [...excess.values()]
}

export function readRewindCheckpointStorage(
  db: Database.Database,
  operation: RewindCheckpointRead
): RewindCheckpointReadValues[RewindCheckpointRead['kind']] {
  switch (operation.kind) {
    case 'lookup':
      return lookupCheckpoint(db, operation.sessionId, operation.itemId)
    case 'latest-ready': {
      const row =
        operation.wslDistro === null
          ? db
              .prepare(
                `SELECT ${SELECT_COLUMNS} FROM journal_rewind_checkpoints
                 WHERE session_id=? AND cwd=? AND wsl_distro IS NULL AND status='ready'
                 ORDER BY captured_at DESC LIMIT 1`
              )
              .get(operation.sessionId, operation.cwd)
          : db
              .prepare(
                `SELECT ${SELECT_COLUMNS} FROM journal_rewind_checkpoints
                 WHERE session_id=? AND cwd=? AND wsl_distro=? AND status='ready'
                 ORDER BY captured_at DESC LIMIT 1`
              )
              .get(operation.sessionId, operation.cwd, operation.wslDistro)
      return row ? decodeRow(row) : null
    }
    case 'list-session':
      return listSessionRows(db, operation.sessionId)
    case 'count-session': {
      const row = db
        .prepare('SELECT COUNT(*) AS count FROM journal_rewind_checkpoints WHERE session_id=?')
        .get(operation.sessionId)
      return Number(row?.count ?? 0)
    }
    case 'list-deleting':
      return db
        .prepare(
          `SELECT ${SELECT_COLUMNS} FROM journal_rewind_checkpoints
           WHERE status='deleting' ORDER BY captured_at ASC LIMIT ?`
        )
        .all(operation.limit)
        .map(decodeRow)
    case 'filter-deleting': {
      const checkStmt = db.prepare(
        `SELECT 1 FROM journal_rewind_checkpoints WHERE session_id=? AND item_id=? AND status='deleting'`
      )
      return operation.itemIds.filter((itemId) =>
        Boolean(checkStmt.get(operation.sessionId, itemId))
      )
    }
    case 'select-for-prune':
      return selectForPrune(db, operation.sessionId, operation.itemIds)
    case 'list-excess':
      return listExcessRows(db, operation.sessionId, operation.maxReady, operation.maxTotal)
  }
}

export function applyRewindCheckpointStorage(
  db: Database.Database,
  operation: RewindCheckpointEffect
): RewindCheckpointEffectValues[RewindCheckpointEffect['kind']] {
  switch (operation.kind) {
    case 'upsert': {
      const { row } = operation
      db.prepare(
        `INSERT INTO journal_rewind_checkpoints
           (session_id, item_id, checkpoint_ref, cwd, wsl_distro, git_common_dir, status, captured_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id, item_id) DO UPDATE SET
           checkpoint_ref=excluded.checkpoint_ref,
           cwd=excluded.cwd,
           wsl_distro=excluded.wsl_distro,
           git_common_dir=excluded.git_common_dir,
           status=excluded.status,
           captured_at=excluded.captured_at`
      ).run(
        row.sessionId,
        row.itemId,
        row.checkpointRef,
        row.cwd,
        row.wslDistro,
        row.gitCommonDir,
        row.status,
        row.capturedAt
      )
      return undefined
    }
    case 'mark-deleting': {
      const capturedAt = operation.capturedAt
      const sql =
        capturedAt !== undefined
          ? `UPDATE journal_rewind_checkpoints SET status='deleting', captured_at=? WHERE session_id=?`
          : `UPDATE journal_rewind_checkpoints SET status='deleting' WHERE session_id=?`
      const runOne = (stmt: ReturnType<Database.Database['prepare']>, args: string[]) =>
        capturedAt !== undefined ? stmt.run(capturedAt, ...args) : stmt.run(...args)
      if (operation.itemIds && operation.itemIds.length > 0) {
        const stmt = db.prepare(`${sql} AND item_id=?`)
        for (const itemId of operation.itemIds) {
          runOne(stmt, [operation.sessionId, itemId])
        }
      } else {
        runOne(db.prepare(sql), [operation.sessionId])
      }
      return undefined
    }
    case 'delete-exact': {
      const removeStmt = db.prepare(
        operation.onlyDeleting
          ? `DELETE FROM journal_rewind_checkpoints WHERE session_id=? AND item_id=? AND status='deleting'`
          : 'DELETE FROM journal_rewind_checkpoints WHERE session_id=? AND item_id=?'
      )
      for (const itemId of operation.itemIds) {
        removeStmt.run(operation.sessionId, itemId)
      }
      return undefined
    }
    case 'delete-session': {
      const rows = listSessionRows(db, operation.sessionId)
      if (rows.length > 0) {
        db.prepare('DELETE FROM journal_rewind_checkpoints WHERE session_id=?').run(
          operation.sessionId
        )
      }
      return rows
    }
  }
}
