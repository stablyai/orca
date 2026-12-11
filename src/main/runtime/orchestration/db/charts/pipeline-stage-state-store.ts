import type { OrchestrationDb } from '../orchestration-db'
import type {
  PipelineStageDecision,
  PipelineStageLaunchStatus,
  PipelineStageStateRecord,
  RecordPipelineStageTransitionInput,
  UpdatePipelineStageLaunchInput
} from './chart-store-types'

type PipelineStageStateRow = {
  run_id: string
  edge_id: string
  trigger_dispatch_id: string
  decision: PipelineStageDecision
  reject_count: number
  gate_id: string | null
  launch_status: PipelineStageLaunchStatus
  launch_error: string | null
  deferred_action: 'accept' | null
  created_at: string
}

const PIPELINE_STAGE_COLS =
  'run_id, edge_id, trigger_dispatch_id, decision, reject_count, gate_id, launch_status, launch_error, deferred_action, created_at'

function toPipelineStageRecord(row: PipelineStageStateRow): PipelineStageStateRecord {
  return {
    runId: row.run_id,
    edgeId: row.edge_id,
    triggerDispatchId: row.trigger_dispatch_id,
    decision: row.decision,
    rejectCount: row.reject_count,
    gateId: row.gate_id,
    launchStatus: row.launch_status ?? 'launched',
    launchError: row.launch_error ?? null,
    deferredAction: row.deferred_action ?? null,
    createdAt: row.created_at
  }
}

function recordPipelineStageTransition(
  this: OrchestrationDb,
  input: RecordPipelineStageTransitionInput
): { inserted: boolean; record: PipelineStageStateRecord } {
  this.db.exec('SAVEPOINT record_pipeline_stage')
  try {
    const info = this.db
      .prepare(
        `INSERT OR IGNORE INTO orchestration_pipeline_stage_state (
           run_id, edge_id, trigger_dispatch_id, decision, reject_count, gate_id, launch_status, launch_error, deferred_action
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        input.runId,
        input.edgeId,
        input.triggerDispatchId,
        input.decision,
        input.rejectCount ?? 0,
        input.gateId ?? null,
        input.launchStatus ?? 'launched',
        input.launchError ?? null,
        input.deferredAction ?? null
      )
    const row = this.db
      .prepare(
        `SELECT ${PIPELINE_STAGE_COLS}
         FROM orchestration_pipeline_stage_state
         WHERE run_id = ? AND edge_id = ? AND trigger_dispatch_id = ?`
      )
      .get(input.runId, input.edgeId, input.triggerDispatchId)
    this.db.exec('RELEASE record_pipeline_stage')
    return {
      inserted: info.changes > 0,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: primary key row was inserted or already existed.
      record: toPipelineStageRecord(row as PipelineStageStateRow)
    }
  } catch (error) {
    try {
      this.db.exec('ROLLBACK TO record_pipeline_stage')
      this.db.exec('RELEASE record_pipeline_stage')
    } catch {
      // Preserve primary error if savepoint rollback fails.
    }
    throw error
  }
}

function getPipelineStageTransition(
  this: OrchestrationDb,
  runId: string,
  edgeId: string,
  triggerDispatchId: string
): PipelineStageStateRecord | null {
  const row = this.db
    .prepare(
      `SELECT ${PIPELINE_STAGE_COLS}
       FROM orchestration_pipeline_stage_state
       WHERE run_id = ? AND edge_id = ? AND trigger_dispatch_id = ?`
    )
    .get(runId, edgeId, triggerDispatchId)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: column list matches PipelineStageStateRow.
  return row ? toPipelineStageRecord(row as PipelineStageStateRow) : null
}

function updatePipelineStageLaunchState(
  this: OrchestrationDb,
  runId: string,
  edgeId: string,
  triggerDispatchId: string,
  update: UpdatePipelineStageLaunchInput
): PipelineStageStateRecord | null {
  const assignments: string[] = []
  const values: (string | null)[] = []
  if (update.launchStatus !== undefined) {
    assignments.push('launch_status = ?')
    values.push(update.launchStatus)
  }
  if (update.launchError !== undefined) {
    assignments.push('launch_error = ?')
    values.push(update.launchError)
  }
  if (update.deferredAction !== undefined) {
    assignments.push('deferred_action = ?')
    values.push(update.deferredAction)
  }
  if (update.gateId !== undefined) {
    assignments.push('gate_id = ?')
    values.push(update.gateId)
  }
  if (assignments.length > 0) {
    this.db
      .prepare(
        `UPDATE orchestration_pipeline_stage_state
         SET ${assignments.join(', ')}
         WHERE run_id = ? AND edge_id = ? AND trigger_dispatch_id = ?`
      )
      .run(...values, runId, edgeId, triggerDispatchId)
  }
  return this.getPipelineStageTransition(runId, edgeId, triggerDispatchId)
}

function getPipelineEdgeRejectCount(this: OrchestrationDb, runId: string, edgeId: string): number {
  const row = this.db
    .prepare(
      `SELECT COUNT(*) AS count
       FROM orchestration_pipeline_stage_state
       WHERE run_id = ? AND edge_id = ? AND decision = 'rejected'`
    )
    .get(runId, edgeId)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: COUNT(*) always returns one numeric column.
  return (row as { count: number }).count
}

function findPipelineGateEscalation(
  this: OrchestrationDb,
  runId: string,
  edgeId: string
): PipelineStageStateRecord | null {
  const row = this.db
    .prepare(
      `SELECT ${PIPELINE_STAGE_COLS}
       FROM orchestration_pipeline_stage_state
       WHERE run_id = ? AND edge_id = ? AND decision = 'escalated'
       ORDER BY rowid DESC
       LIMIT 1`
    )
    .get(runId, edgeId)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: column list matches PipelineStageStateRow.
  return row ? toPipelineStageRecord(row as PipelineStageStateRow) : null
}

function findPipelineStageTransitionByGateId(
  this: OrchestrationDb,
  gateId: string
): PipelineStageStateRecord | null {
  const row = this.db
    .prepare(
      `SELECT ${PIPELINE_STAGE_COLS}
       FROM orchestration_pipeline_stage_state
       WHERE gate_id = ?
       LIMIT 1`
    )
    .get(gateId)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: column list matches PipelineStageStateRow.
  return row ? toPipelineStageRecord(row as PipelineStageStateRow) : null
}

function listDeferredAcceptStageTransitions(
  this: OrchestrationDb,
  taskId: string
): PipelineStageStateRecord[] {
  const rows = this.db
    .prepare(
      `SELECT ${PIPELINE_STAGE_COLS.split(', ')
        .map((c) => `s.${c}`)
        .join(', ')}
       FROM orchestration_pipeline_stage_state s
       JOIN decision_gates g ON g.id = s.gate_id
       WHERE g.task_id = ? AND s.deferred_action = 'accept'
       ORDER BY s.rowid ASC`
    )
    .all(taskId)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: column list matches PipelineStageStateRow.
  return (rows as PipelineStageStateRow[]).map(toPipelineStageRecord)
}

function listUnlaunchedPipelineStageTransitions(
  this: OrchestrationDb,
  runId?: string
): PipelineStageStateRecord[] {
  const rows = runId
    ? this.db
        .prepare(
          `SELECT ${PIPELINE_STAGE_COLS}
           FROM orchestration_pipeline_stage_state
           WHERE run_id = ? AND decision = 'advanced' AND launch_status = 'pending'
           ORDER BY rowid ASC`
        )
        .all(runId)
    : this.db
        .prepare(
          `SELECT ${PIPELINE_STAGE_COLS}
           FROM orchestration_pipeline_stage_state
           WHERE decision = 'advanced' AND launch_status = 'pending'
           ORDER BY rowid ASC`
        )
        .all()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: column list matches PipelineStageStateRow.
  return (rows as PipelineStageStateRow[]).map(toPipelineStageRecord)
}

function clearFailedPipelineStageLaunches(
  this: OrchestrationDb,
  runId: string,
  edgeId: string
): void {
  this.db
    .prepare(
      `UPDATE orchestration_pipeline_stage_state
       SET launch_status = 'launched', launch_error = NULL
       WHERE run_id = ? AND edge_id = ? AND launch_status = 'failed'`
    )
    .run(runId, edgeId)
}

export function attachPipelineStageStateStore(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    recordPipelineStageTransition,
    getPipelineStageTransition,
    updatePipelineStageLaunchState,
    getPipelineEdgeRejectCount,
    findPipelineGateEscalation,
    findPipelineStageTransitionByGateId,
    listDeferredAcceptStageTransitions,
    listUnlaunchedPipelineStageTransitions,
    clearFailedPipelineStageLaunches
  })
}
