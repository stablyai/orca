import type { OrchestrationDb } from '../orchestration-db'
import { OrchestrationError } from '../../orchestration-error'
import type { DispatchContextRow } from '../orchestration-records'

export const PIPELINE_RUN_AUTHORITY_SCHEMA = `
  CREATE TABLE IF NOT EXISTS pipeline_run_authorities (
    run_id TEXT PRIMARY KEY NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    pipeline_run_id TEXT,
    dispatch_id TEXT UNIQUE,
    invocation_id TEXT,
    completion_mode TEXT CHECK (completion_mode IN ('response', 'report')),
    request_message_id TEXT,
    CHECK ((dispatch_id IS NULL) = (invocation_id IS NULL)),
    CHECK ((dispatch_id IS NULL) = (completion_mode IS NULL)),
    CHECK (request_message_id IS NULL OR completion_mode = 'response')
  );
`

export type PipelineDispatchAuthority = {
  invocationId: string
  completionMode: 'response' | 'report'
}

export type PipelineDispatchClaim = PipelineDispatchAuthority & { pipelineRunId: string }

export function pipelineDispatchBinding(dispatch: DispatchContextRow): string {
  return JSON.stringify([
    dispatch.run_id,
    dispatch.task_id,
    dispatch.consumer_generation,
    dispatch.assignee_handle,
    dispatch.assignee_pane_key,
    dispatch.assignee_orca_session_id,
    dispatch.process_incarnation
  ])
}

export function pipelineRunConsumerRefusal(runId: string): OrchestrationError {
  return new OrchestrationError('consumer_fenced', `Run ${runId} is coordinated by its pipeline.`, {
    effectsApplied: false
  })
}

export function assertRunHasExternalConsumer(db: OrchestrationDb, runId: string): void {
  if (db.db.prepare('SELECT 1 FROM pipeline_run_authorities WHERE run_id = ?').get(runId)) {
    throw pipelineRunConsumerRefusal(runId)
  }
}

export function claimPipelineDispatchAuthority(
  db: OrchestrationDb,
  runId: string,
  dispatchId: string,
  authority: PipelineDispatchClaim
): void {
  const claimed = db.db
    .prepare(
      `UPDATE pipeline_run_authorities SET dispatch_id = ?, invocation_id = ?, completion_mode = ?
       WHERE run_id = ? AND pipeline_run_id = ? AND dispatch_id IS NULL`
    )
    .run(
      dispatchId,
      authority.invocationId,
      authority.completionMode,
      runId,
      authority.pipelineRunId
    )
  if (claimed.changes !== 1) {
    throw new Error('pipeline_dispatch_conflict')
  }
}

export function pipelineDispatchAuthority(
  db: OrchestrationDb,
  dispatchId: string
):
  | (PipelineDispatchAuthority & {
      requestMessageId: string | null
      requestBinding: string | null
      requestSessionId: string | null
    })
  | undefined {
  const row = db.db
    .prepare(
      `SELECT invocation_id AS invocationId, completion_mode AS completionMode,
              request_message_id AS requestMessageId, request_binding AS requestBinding,
              request_session_id AS requestSessionId
       FROM pipeline_run_authorities WHERE dispatch_id = ?`
    )
    .get(dispatchId)
  if (!row) {
    return undefined
  }
  const { invocationId, completionMode, requestMessageId, requestBinding, requestSessionId } = row
  if (
    typeof invocationId !== 'string' ||
    (completionMode !== 'response' && completionMode !== 'report') ||
    (requestMessageId !== null && typeof requestMessageId !== 'string') ||
    (requestBinding !== null && typeof requestBinding !== 'string') ||
    (requestSessionId !== null && typeof requestSessionId !== 'string')
  ) {
    throw new Error('pipeline_dispatch_conflict')
  }
  return { invocationId, completionMode, requestMessageId, requestBinding, requestSessionId }
}

export function pipelineInvocationDispatch(
  db: OrchestrationDb,
  pipelineRunId: string,
  invocationId: string
): string | undefined {
  const rows = db.db
    .prepare(
      'SELECT dispatch_id FROM pipeline_run_authorities WHERE pipeline_run_id = ? AND invocation_id = ? LIMIT 2'
    )
    .all(pipelineRunId, invocationId)
  if (rows.length > 1) {
    throw new Error('pipeline_dispatch_conflict')
  }
  const dispatchId = rows[0]?.dispatch_id
  return typeof dispatchId === 'string' ? dispatchId : undefined
}

export function pinPipelineDispatchRequest(
  db: OrchestrationDb,
  dispatchId: string,
  requestMessageId: string,
  sessionId?: string
): void {
  db.db.exec('BEGIN IMMEDIATE')
  try {
    const dispatch = db.getDispatchContextById(dispatchId)
    if (
      !dispatch?.assignee_orca_session_id ||
      db.isWorkerStopRequested(dispatchId) ||
      !['pending', 'dispatched'].includes(dispatch.status) ||
      db.getDispatchContext(dispatch.task_id)?.id !== dispatchId
    ) {
      throw new Error('pipeline_response_dispatch_conflict')
    }
    const binding = pipelineDispatchBinding(dispatch)
    const deliverySession = sessionId ?? dispatch.assignee_orca_session_id
    const pinned = db.db
      .prepare(
        `UPDATE pipeline_run_authorities SET request_message_id = ?, request_binding = ?, request_session_id = ?
       WHERE dispatch_id = ? AND completion_mode = 'response'
         AND (request_message_id IS NULL OR (request_message_id = ? AND request_binding = ? AND request_session_id = ?))`
      )
      .run(
        requestMessageId,
        binding,
        deliverySession,
        dispatchId,
        requestMessageId,
        binding,
        deliverySession
      )
    if (pinned.changes !== 1) {
      throw new Error('pipeline_response_dispatch_conflict')
    }
    db.db.exec('COMMIT')
  } catch (error) {
    if (db.db.isTransaction) {
      db.db.exec('ROLLBACK')
    }
    throw error
  }
}

export function pipelineResponseBindingMatches(
  authority: NonNullable<ReturnType<typeof pipelineDispatchAuthority>>,
  dispatch: DispatchContextRow
): boolean {
  return authority.requestBinding === null
    ? authority.requestSessionId === null && dispatch.consumer_generation === 1
    : authority.requestBinding === pipelineDispatchBinding(dispatch)
}
