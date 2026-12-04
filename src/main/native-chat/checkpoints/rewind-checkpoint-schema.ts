import type Database from '../../sqlite/sync-database'

export type RewindCheckpointStatus =
  | 'capturing'
  | 'ready'
  | 'missing'
  | 'error'
  | 'stale'
  | 'deleting'

export type RewindCheckpointRow = {
  sessionId: string
  itemId: string
  checkpointRef: string
  cwd: string
  wslDistro: string | null
  gitCommonDir: string | null
  status: RewindCheckpointStatus
  capturedAt: number
}

const REWIND_CHECKPOINTS_SCHEMA = `
CREATE TABLE IF NOT EXISTS journal_rewind_checkpoints (
  session_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  checkpoint_ref TEXT NOT NULL,
  cwd TEXT NOT NULL,
  wsl_distro TEXT,
  git_common_dir TEXT,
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
}

export type RewindCheckpointRead =
  | { kind: 'lookup'; sessionId: string; itemId: string }
  | { kind: 'latest-ready'; sessionId: string; cwd: string; wslDistro: string | null }
  | { kind: 'list-session'; sessionId: string }
  | { kind: 'count-session'; sessionId: string }
  | { kind: 'list-deleting'; limit: number }
  | { kind: 'filter-deleting'; sessionId: string; itemIds: readonly string[] }
  | { kind: 'select-for-prune'; sessionId: string; itemIds: readonly string[] }
  | { kind: 'list-excess'; sessionId: string; maxReady: number; maxTotal: number }

export type RewindCheckpointReadValues = {
  lookup: RewindCheckpointRow | null
  'latest-ready': RewindCheckpointRow | null
  'list-session': RewindCheckpointRow[]
  'count-session': number
  'list-deleting': RewindCheckpointRow[]
  'filter-deleting': string[]
  'select-for-prune': RewindCheckpointRow[]
  'list-excess': RewindCheckpointRow[]
}

export type RewindCheckpointEffect =
  | { kind: 'upsert'; row: RewindCheckpointRow }
  | { kind: 'mark-deleting'; sessionId: string; itemIds?: readonly string[]; capturedAt?: number }
  | { kind: 'delete-exact'; sessionId: string; itemIds: readonly string[]; onlyDeleting?: boolean }
  | { kind: 'delete-session'; sessionId: string }

export type RewindCheckpointEffectValues = {
  upsert: void
  'mark-deleting': void
  'delete-exact': void
  'delete-session': RewindCheckpointRow[]
}

export type RewindCheckpointStorage = {
  readonly readOnly: boolean
  readonly isClosed: boolean
  read<O extends RewindCheckpointRead>(
    operation: O,
    signal?: AbortSignal
  ): Promise<RewindCheckpointReadValues[O['kind']]>
  write<O extends RewindCheckpointEffect>(
    operation: O
  ): Promise<RewindCheckpointEffectValues[O['kind']]>
}
