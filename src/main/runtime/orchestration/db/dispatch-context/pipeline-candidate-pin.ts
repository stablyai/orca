import type { OrchestrationDb } from '../orchestration-db'
import type { DispatchContextRow } from '../orchestration-records'
import { pipelineDispatchAuthority, pipelineDispatchBinding } from '../runs/pipeline-run-authority'

export const PIPELINE_CANDIDATE_PIN_SCHEMA = `
  CREATE TABLE IF NOT EXISTS pipeline_candidate_pins (
    dispatch_id TEXT PRIMARY KEY NOT NULL REFERENCES dispatch_contexts(id) ON DELETE CASCADE,
    invocation_id TEXT NOT NULL,
    candidate_digest TEXT,
    binding TEXT NOT NULL
  );
`

export function pipelineCandidatePin(db: OrchestrationDb, dispatchId: string) {
  const pin = db.db
    .prepare(
      `SELECT invocation_id AS invocationId, candidate_digest AS digest, binding
     FROM pipeline_candidate_pins WHERE dispatch_id = ?`
    )
    .get(dispatchId)
  if (!pin) {
    return undefined
  }
  const { invocationId, digest, binding } = pin
  if (
    typeof invocationId !== 'string' ||
    (digest !== null && typeof digest !== 'string') ||
    typeof binding !== 'string'
  ) {
    throw new Error('pipeline_candidate_conflict')
  }
  return { invocationId, digest, binding }
}

export function pinPipelineCandidate(
  db: OrchestrationDb,
  attested: DispatchContextRow,
  invocationId: string,
  operation: { kind: 'prepare'; replay: boolean } | { kind: 'pin'; digest: string }
): void {
  db.db.exec('BEGIN IMMEDIATE')
  try {
    const current = db.getDispatchContextById(attested.id)
    const binding = pipelineDispatchBinding(attested)
    const authority = pipelineDispatchAuthority(db, attested.id)
    if (
      !current ||
      pipelineDispatchBinding(current) !== binding ||
      db.getDispatchContext(current.task_id)?.id !== current.id ||
      (current.assignee_orca_session_id !== null && authority?.completionMode !== 'report') ||
      (authority &&
        (authority.invocationId !== invocationId || authority.completionMode !== 'report'))
    ) {
      throw new Error('pipeline_candidate_dispatch_changed')
    }
    const existing = pipelineCandidatePin(db, current.id)
    if (
      existing &&
      (existing.binding !== binding ||
        existing.invocationId !== invocationId ||
        (operation.kind === 'pin' &&
          existing.digest !== null &&
          existing.digest !== operation.digest))
    ) {
      throw new Error('pipeline_candidate_conflict')
    }
    if (existing?.digest) {
      db.db.exec('COMMIT')
      return
    }
    const worker = db.getWorkerDispatch(current.id)
    if (
      !['pending', 'dispatched'].includes(current.status) ||
      current.capability_revoked_at ||
      !worker ||
      !['starting', 'ready', 'start_unknown'].includes(worker.state)
    ) {
      throw new Error('pipeline_candidate_dispatch_inactive')
    }
    if (operation.kind === 'prepare') {
      if (!existing) {
        if (operation.replay && current.consumer_generation !== 1) {
          throw new Error('pipeline_candidate_dispatch_changed')
        }
        db.db
          .prepare(
            'INSERT INTO pipeline_candidate_pins (dispatch_id, invocation_id, binding) VALUES (?, ?, ?)'
          )
          .run(current.id, invocationId, binding)
      }
    } else {
      if (!existing) {
        throw new Error('pipeline_candidate_conflict')
      }
      db.db
        .prepare('UPDATE pipeline_candidate_pins SET candidate_digest = ? WHERE dispatch_id = ?')
        .run(operation.digest, current.id)
    }
    db.db.exec('COMMIT')
  } catch (error) {
    if (db.db.isTransaction) {
      db.db.exec('ROLLBACK')
    }
    throw error
  }
}
