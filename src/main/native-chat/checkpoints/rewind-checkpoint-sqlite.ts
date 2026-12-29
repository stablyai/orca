import type Database from '../../sqlite/sync-database'
import type {
  RewindCheckpointEffect,
  RewindCheckpointEffectValues,
  RewindCheckpointRead,
  RewindCheckpointReadValues,
  RewindCheckpointRow,
  RewindCheckpointStatus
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
  folder_target TEXT,
  linked_folder TEXT,
  workspace_clock_ms REAL,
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
  if (!columns.some((column) => column.name === 'git_common_dir')) {
    db.exec('ALTER TABLE journal_rewind_checkpoints ADD COLUMN git_common_dir TEXT')
  }
  if (!columns.some((column) => column.name === 'folder_target')) {
    db.exec('ALTER TABLE journal_rewind_checkpoints ADD COLUMN folder_target TEXT')
  }
  if (!columns.some((column) => column.name === 'linked_folder')) {
    db.exec('ALTER TABLE journal_rewind_checkpoints ADD COLUMN linked_folder TEXT')
  }
  if (!columns.some((column) => column.name === 'workspace_clock_ms')) {
    db.exec('ALTER TABLE journal_rewind_checkpoints ADD COLUMN workspace_clock_ms REAL')
  }
}

const SELECT_COLUMNS =
  'session_id, item_id, checkpoint_ref, cwd, wsl_distro, git_common_dir, folder_target, linked_folder, workspace_clock_ms, status, captured_at'
const SELECT_R_COLUMNS =
  'r.session_id, r.item_id, r.checkpoint_ref, r.cwd, r.wsl_distro, r.git_common_dir, r.folder_target, r.linked_folder, r.workspace_clock_ms, r.status, r.captured_at'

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
    folderTarget: typeof raw.folder_target === 'string' ? raw.folder_target : null,
    linkedFolder: typeof raw.linked_folder === 'string' ? raw.linked_folder : null,
    workspaceClockMs: typeof raw.workspace_clock_ms === 'number' ? raw.workspace_clock_ms : null,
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
  const byProvider = db
    .prepare(
      `SELECT ${SELECT_R_COLUMNS} FROM journal_rewind_checkpoints r
       JOIN journal_chat_state c ON c.session_id=r.session_id
       CROSS JOIN journal_submission_attempts a INDEXED BY journal_submission_item
         ON a.session_id=c.session_id AND a.epoch=c.epoch AND a.item_id=r.item_id AND a.current=1
       WHERE r.session_id=? AND a.provider_item_id=?
       ORDER BY r.captured_at DESC, r.item_id ASC
       LIMIT 1`
    )
    .get(sessionId, itemId)
  return byProvider ? decodeRow(byProvider) : null
}

function selectForPrune(
  db: Database.Database,
  sessionId: string,
  itemIds: readonly string[]
): RewindCheckpointRow[] {
  if (itemIds.length === 0) {
    return []
  }
  const wantedJson = JSON.stringify(itemIds)
  return db
    .prepare(
      `SELECT ${SELECT_R_COLUMNS} FROM journal_rewind_checkpoints r
       LEFT JOIN journal_chat_state c ON c.session_id=r.session_id
       LEFT JOIN journal_submission_attempts a INDEXED BY journal_submission_item
         ON a.session_id=c.session_id AND a.epoch=c.epoch AND a.item_id=r.item_id AND a.current=1
       WHERE r.session_id=?
         AND (
           r.item_id IN (SELECT value FROM json_each(?))
           OR (a.provider_item_id <> '' AND a.provider_item_id IN (SELECT value FROM json_each(?)))
         )
       ORDER BY r.captured_at DESC, r.item_id ASC`
    )
    .all(sessionId, wantedJson, wantedJson)
    .map(decodeRow)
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
           (session_id, item_id, checkpoint_ref, cwd, wsl_distro, git_common_dir, folder_target, linked_folder, workspace_clock_ms, status, captured_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id, item_id) DO UPDATE SET
           checkpoint_ref=excluded.checkpoint_ref,
           cwd=excluded.cwd,
           wsl_distro=excluded.wsl_distro,
           git_common_dir=excluded.git_common_dir,
           folder_target=excluded.folder_target,
           linked_folder=excluded.linked_folder,
           workspace_clock_ms=excluded.workspace_clock_ms,
           status=excluded.status,
           captured_at=excluded.captured_at
         -- Deleted while its capture ran: finishing must not bring it back.
         WHERE NOT (status='deleting' AND excluded.status IN ('ready', 'error'))`
      ).run(
        row.sessionId,
        row.itemId,
        row.checkpointRef,
        row.cwd,
        row.wslDistro,
        row.gitCommonDir,
        row.folderTarget ?? null,
        row.linkedFolder ?? null,
        row.workspaceClockMs ?? null,
        row.status,
        row.capturedAt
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
