import type { OrchestrationDb } from '../orchestration-db'
import { installRecordedReviewCloneSources } from '../../../../agent-launch/trust/review-clone-trust-source'
import { readDispatchPlacement } from '../hosts/host-work-needs-store'
import { WORKER_DISPATCH_WORKTREE_EXPR } from './worker-created-worktrees'
import {
  WORKER_ATTACH_ROLES,
  type WorkerAttachment,
  type WorkerAttachRole
} from '../../../../../shared/orchestration/workers/worker-attach-contract'

/** Agents attached to a worker (arch §10), on whichever side ran or routed their start: the host
 *  that runs them, and the coordinator that placed them on a paired server. */
export const WORKER_ATTACHMENT_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS worker_attachments (
  dispatch_id         TEXT PRIMARY KEY,
  parent_dispatch_id  TEXT NOT NULL,
  role                TEXT NOT NULL CHECK(role IN ('peer', 'tester', 'reviewer')),
  keep                INTEGER NOT NULL DEFAULT 0,
  environment_id      TEXT NOT NULL,
  snapshot_commit     TEXT,
  snapshot_path       TEXT,
  snapshot_workspace  TEXT,
  snapshot_source     TEXT,
  snapshot_ref        TEXT,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_worker_attachments_parent ON worker_attachments(parent_dispatch_id);
`

export type RecordedAttachment = Omit<WorkerAttachment, 'createdAt'>

export function recordWorkerAttachment(db: OrchestrationDb, attachment: RecordedAttachment): void {
  db.db
    .prepare(
      `INSERT INTO worker_attachments
         (dispatch_id, parent_dispatch_id, role, keep, environment_id, snapshot_commit, snapshot_path,
          snapshot_workspace, snapshot_source, snapshot_ref)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`
    )
    .run(
      attachment.dispatchId,
      attachment.parentDispatchId,
      attachment.role,
      attachment.keep ? 1 : 0,
      attachment.environmentId,
      attachment.snapshotCommit,
      attachment.snapshotPath,
      attachment.snapshotWorkspaceId,
      attachment.snapshotSourcePath,
      attachment.snapshotRef
    )
}

function fromRow(row: Record<string, unknown>): WorkerAttachment | null {
  const role = WORKER_ATTACH_ROLES.find((r): r is WorkerAttachRole => r === row.role)
  if (
    typeof row.dispatch_id !== 'string' ||
    typeof row.parent_dispatch_id !== 'string' ||
    typeof row.environment_id !== 'string' ||
    !role
  ) {
    return null
  }
  return {
    dispatchId: row.dispatch_id,
    parentDispatchId: row.parent_dispatch_id,
    role,
    keep: row.keep === 1,
    environmentId: row.environment_id,
    snapshotCommit: typeof row.snapshot_commit === 'string' ? row.snapshot_commit : null,
    snapshotPath: typeof row.snapshot_path === 'string' ? row.snapshot_path : null,
    snapshotWorkspaceId: typeof row.snapshot_workspace === 'string' ? row.snapshot_workspace : null,
    snapshotSourcePath: typeof row.snapshot_source === 'string' ? row.snapshot_source : null,
    snapshotRef: typeof row.snapshot_ref === 'string' ? row.snapshot_ref : null,
    createdAt: typeof row.created_at === 'string' ? row.created_at : ''
  }
}

/** The agents attached to a worker, oldest first (move/resume and lifecycle read this). */
export function listWorkerAttachments(
  db: OrchestrationDb,
  parentDispatchId: string
): WorkerAttachment[] {
  return db.db
    .prepare(
      'SELECT * FROM worker_attachments WHERE parent_dispatch_id = ? ORDER BY created_at, dispatch_id'
    )
    .all(parentDispatchId)
    .flatMap((row) => fromRow(row) ?? [])
}

/** What a Dispatch is attached to, if it is an attached agent. */
export function getWorkerAttachment(
  db: OrchestrationDb,
  dispatchId: string
): WorkerAttachment | null {
  const row = db.db
    .prepare('SELECT * FROM worker_attachments WHERE dispatch_id = ?')
    .get(dispatchId)
  return row ? fromRow(row) : null
}

/** worker-show's view: what this Dispatch is attached to, and the agents attached to it. */
export function workerAttachmentFields(
  db: OrchestrationDb,
  dispatchId: string
): { attachedTo?: WorkerAttachment; attachments?: WorkerAttachment[] } {
  const attachedTo = getWorkerAttachment(db, dispatchId)
  const attachments = listWorkerAttachments(db, dispatchId)
  return {
    ...(attachedTo ? { attachedTo } : {}),
    ...(attachments.length > 0 ? { attachments } : {})
  }
}

/** worker-show's fleet fields: why placement chose its host, and its attachments. */
export function workerShowFleetFields(db: OrchestrationDb, dispatchId: string, runId: string) {
  return {
    coordinatedFrom: db.peerRuns.getPeerRun(runId)?.home_label ?? null,
    placement: readDispatchPlacement(db, dispatchId),
    ...workerAttachmentFields(db, dispatchId)
  }
}

/** Reviewers whose snapshot is still recorded, for the startup sweep. */
export function listSnapshotAttachments(db: OrchestrationDb): WorkerAttachment[] {
  return db.db
    .prepare('SELECT * FROM worker_attachments WHERE snapshot_ref IS NOT NULL')
    .all()
    .flatMap((row) => fromRow(row) ?? [])
}

/** Forgets a reviewer's snapshot once it was removed. */
export function clearAttachmentSnapshot(db: OrchestrationDb, dispatchId: string): void {
  db.db
    .prepare(
      `UPDATE worker_attachments SET snapshot_path = NULL, snapshot_workspace = NULL,
         snapshot_source = NULL, snapshot_ref = NULL WHERE dispatch_id = ?`
    )
    .run(dispatchId)
}

/** The worktree of the worker a reviewer's clone (its folder workspace) copies, when that worker runs here. */
export function reviewerCloneSourceWorktree(
  db: OrchestrationDb,
  folderWorkspaceId: string
): string | undefined {
  const row = db.db
    .prepare(
      `SELECT ${WORKER_DISPATCH_WORKTREE_EXPR} AS worktree_id FROM worker_dispatches
       WHERE dispatch_id = (SELECT parent_dispatch_id FROM worker_attachments
                            WHERE snapshot_workspace = ? AND role = 'reviewer')`
    )
    .get(folderWorkspaceId)
  return typeof row?.worktree_id === 'string' ? row.worktree_id : undefined
}

/** Lets a reviewer's clone take the trust of the worker repo it copies, from this db's attachments. */
export function withReviewerCloneSources(db: OrchestrationDb): OrchestrationDb {
  installRecordedReviewCloneSources((folderId) => reviewerCloneSourceWorktree(db, folderId))
  return db
}
