import type { OrchestrationDb } from '../orchestration-db'
import {
  WORKER_TRANSFER_KINDS,
  type WorkerTransfer
} from '../../../../../shared/orchestration/transfer/worker-transfer-contract'

/** Commits and files this coordinator moved between its workers' hosts (share, send-files). */
export const WORKER_TRANSFER_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS worker_transfers (
  transfer_id         TEXT PRIMARY KEY,
  kind                TEXT NOT NULL CHECK(kind IN ('commits', 'files')),
  from_dispatch_id    TEXT NOT NULL,
  to_dispatch_id      TEXT,
  -- The target as a key: dispatch:<id> or host:<environment id>; seq counts per (from, target).
  target_key          TEXT NOT NULL,
  from_host           TEXT NOT NULL,
  to_host             TEXT NOT NULL,
  seq                 INTEGER NOT NULL,
  ref                 TEXT,
  tip                 TEXT,
  commit_count        INTEGER NOT NULL DEFAULT 0,
  files               TEXT NOT NULL DEFAULT '[]',
  inbox               TEXT,
  review_workspace_id TEXT,
  bytes               INTEGER NOT NULL,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE(from_dispatch_id, target_key, kind, seq)
);
CREATE INDEX IF NOT EXISTS idx_worker_transfers_from ON worker_transfers(from_dispatch_id);
CREATE INDEX IF NOT EXISTS idx_worker_transfers_to ON worker_transfers(to_dispatch_id);
`

export type RecordedTransfer = Omit<WorkerTransfer, 'createdAt'> & { targetKey: string }

/** The next sequence number for transfers of this kind from a worker to a target. */
export function nextTransferSeq(
  db: OrchestrationDb,
  fromDispatchId: string,
  targetKey: string,
  kind: WorkerTransfer['kind']
): number {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT below names these columns; SQLite returns them with these types.
  const row = db.db
    .prepare(
      `SELECT COALESCE(MAX(seq), 0) AS seq FROM worker_transfers
       WHERE from_dispatch_id = ? AND target_key = ? AND kind = ?`
    )
    .get(fromDispatchId, targetKey, kind) as { seq: number } | undefined
  return (row?.seq ?? 0) + 1
}

/** The tip of the last commits shared from a worker to a target: the next share starts after it. */
export function lastSharedTip(
  db: OrchestrationDb,
  fromDispatchId: string,
  targetKey: string
): string | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT below names these columns; SQLite returns them with these types.
  const row = db.db
    .prepare(
      `SELECT tip FROM worker_transfers
       WHERE from_dispatch_id = ? AND target_key = ? AND kind = 'commits'
       ORDER BY seq DESC LIMIT 1`
    )
    .get(fromDispatchId, targetKey) as { tip: string | null } | undefined
  return row?.tip ?? null
}

export function recordWorkerTransfer(
  db: OrchestrationDb,
  t: RecordedTransfer,
  createdAt: string | null = null
): void {
  insertTransfer(db, 'INSERT', t, createdAt)
}

/** A transfer its coordinator ran, kept on a host one of its workers runs on; once per transfer. */
export function noteWorkerTransfer(
  db: OrchestrationDb,
  t: RecordedTransfer,
  createdAt: string
): void {
  insertTransfer(db, 'INSERT OR IGNORE', t, createdAt)
}

function insertTransfer(
  db: OrchestrationDb,
  verb: 'INSERT' | 'INSERT OR IGNORE',
  t: RecordedTransfer,
  createdAt: string | null
): void {
  db.db
    .prepare(
      `${verb} INTO worker_transfers
         (transfer_id, kind, from_dispatch_id, to_dispatch_id, target_key, from_host, to_host, seq,
          ref, tip, commit_count, files, inbox, review_workspace_id, bytes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
         COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')))`
    )
    .run(
      t.id,
      t.kind,
      t.fromDispatchId,
      t.toDispatchId,
      t.targetKey,
      t.fromHost,
      t.toHost,
      t.seq,
      t.ref,
      t.tip,
      t.commitCount,
      JSON.stringify(t.files),
      t.inbox,
      t.reviewWorkspaceId,
      t.bytes,
      createdAt
    )
}

/** Transfers from or to a worker, newest first. */
export function listWorkerTransfers(
  db: OrchestrationDb,
  dispatchId: string,
  limit: number
): WorkerTransfer[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT below names these columns; SQLite returns them with these types.
  const rows = db.db
    .prepare(
      `SELECT * FROM worker_transfers WHERE from_dispatch_id = ?1 OR to_dispatch_id = ?1
       ORDER BY created_at DESC, rowid DESC LIMIT ?2`
    )
    .all(dispatchId, limit) as Record<string, unknown>[]
  return rows.flatMap((row) => {
    const kind = WORKER_TRANSFER_KINDS.find((k) => k === row.kind)
    if (!kind) {
      return []
    }
    const text = (key: string): string | null => {
      const value = row[key]
      return typeof value === 'string' ? value : null
    }
    let files: string[] = []
    try {
      const parsed: unknown = JSON.parse(text('files') ?? '[]')
      files = Array.isArray(parsed) ? parsed.filter((f): f is string => typeof f === 'string') : []
    } catch {
      files = []
    }
    return [
      {
        id: text('transfer_id') ?? '',
        kind,
        fromDispatchId: text('from_dispatch_id') ?? '',
        toDispatchId: text('to_dispatch_id'),
        fromHost: text('from_host') ?? '',
        toHost: text('to_host') ?? '',
        seq: Number(row.seq),
        ref: text('ref'),
        tip: text('tip'),
        commitCount: Number(row.commit_count),
        files,
        inbox: text('inbox'),
        reviewWorkspaceId: text('review_workspace_id'),
        bytes: Number(row.bytes),
        createdAt: text('created_at') ?? ''
      }
    ]
  })
}
