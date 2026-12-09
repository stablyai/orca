import { decodeRewindCheckpointStatus } from './rewind-checkpoint-schema'
import type Database from '../../sqlite/sync-database'
import type {
  RewindCheckpointEffect,
  RewindCheckpointEffectValues,
  RewindCheckpointRead,
  RewindCheckpointReadValues,
  RewindCheckpointRow
} from './rewind-checkpoint-schema'

export type { RewindCheckpointRead }
export type RewindCheckpointReadResult = {
  kind: 'rewind-checkpoints'
  value: RewindCheckpointReadValues[RewindCheckpointRead['kind']]
}

const REWIND_CHECKPOINTS_SCHEMA = `
CREATE TABLE IF NOT EXISTS journal_rewind_checkpoints (
  session_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  checkpoint_ref TEXT NOT NULL,
  cwd TEXT NOT NULL,
  wsl_distro TEXT,
  git_common_dir TEXT,
  folder_baseline TEXT,
  status TEXT NOT NULL,
  captured_at INTEGER NOT NULL,
  PRIMARY KEY(session_id, item_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS journal_rewind_checkpoints_session_captured
  ON journal_rewind_checkpoints(session_id, captured_at DESC);
CREATE INDEX IF NOT EXISTS journal_rewind_checkpoints_latest_ready
  ON journal_rewind_checkpoints(session_id, cwd, captured_at DESC)
  WHERE status = 'ready';
CREATE INDEX IF NOT EXISTS journal_rewind_checkpoints_deleting
  ON journal_rewind_checkpoints(captured_at ASC)
  WHERE status = 'deleting';`

/** Additive table without a user_version bump: older builds never read or write it. */
export function ensureRewindCheckpointsTable(db: Database.Database): void {
  db.exec(REWIND_CHECKPOINTS_SCHEMA)
  const columns = db.prepare('PRAGMA table_info(journal_rewind_checkpoints)').all()
  if (!columns.some((column) => column.name === 'folder_baseline')) {
    db.exec('ALTER TABLE journal_rewind_checkpoints ADD COLUMN folder_baseline TEXT')
  }
  if (!columns.some((column) => column.name === 'git_common_dir')) {
    db.exec('ALTER TABLE journal_rewind_checkpoints ADD COLUMN git_common_dir TEXT')
  }
}

const SELECT_COLUMNS =
  'session_id, item_id, checkpoint_ref, cwd, wsl_distro, git_common_dir, status, captured_at'

function decodeRow(raw: Record<string, unknown>): RewindCheckpointRow {
  const nullableText = (value: unknown) =>
    value === undefined || value === null ? null : String(value)
  return {
    sessionId: String(raw.session_id),
    itemId: String(raw.item_id),
    checkpointRef: String(raw.checkpoint_ref),
    cwd: String(raw.cwd),
    wslDistro: nullableText(raw.wsl_distro),
    gitCommonDir: nullableText(raw.git_common_dir),
    status: decodeRewindCheckpointStatus(raw.status),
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
    if (row.status === 'ready' || row.status === 'folder-ready') {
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
    case 'folder-baseline': {
      const row = db
        .prepare(
          "SELECT folder_baseline FROM journal_rewind_checkpoints WHERE session_id=? AND item_id=? AND status='folder-ready'"
        )
        .get(operation.sessionId, operation.itemId)
      return typeof row?.folder_baseline === 'string' ? row.folder_baseline : null
    }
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
           (session_id, item_id, checkpoint_ref, cwd, wsl_distro, git_common_dir, status, captured_at, folder_baseline)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id, item_id) DO UPDATE SET
           checkpoint_ref=excluded.checkpoint_ref,
           cwd=excluded.cwd,
           wsl_distro=excluded.wsl_distro,
           git_common_dir=excluded.git_common_dir,
           folder_baseline=excluded.folder_baseline,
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
        row.capturedAt,
        operation.folderBaseline ?? null
      )
      return undefined
    }
    case 'mark-deleting': {
      const capturedAt = operation.capturedAt
      const statusGuard = operation.onlyDeleting ? ` AND status='deleting'` : ''
      const baseSql =
        capturedAt !== undefined
          ? `UPDATE journal_rewind_checkpoints SET status='deleting', captured_at=? WHERE session_id=?`
          : `UPDATE journal_rewind_checkpoints SET status='deleting' WHERE session_id=?`
      const runOne = (stmt: ReturnType<Database.Database['prepare']>, args: string[]) =>
        capturedAt !== undefined ? stmt.run(capturedAt, ...args) : stmt.run(...args)
      if (operation.itemIds && operation.itemIds.length > 0) {
        const stmt = db.prepare(`${baseSql} AND item_id=?${statusGuard}`)
        for (const itemId of operation.itemIds) {
          runOne(stmt, [operation.sessionId, itemId])
        }
      } else {
        runOne(db.prepare(`${baseSql}${statusGuard}`), [operation.sessionId])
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
