import type { ChartRefusalRecord } from '../../../../../shared/orchestration/charts/chart-live-types'
import { generateId } from '../generated-id'
import type { OrchestrationDb } from '../orchestration-db'
import { toChartSeatLiveStatus } from './chart-store-types'
import { attachPipelineStageStateStore } from './pipeline-stage-state-store'
import type {
  RecordChartRefusalInput,
  SeatBindingRecord,
  SeatIdentityLookup,
  UpsertSeatBindingInput
} from './chart-store-types'

type SeatBindingRow = {
  run_id: string
  seat_id: string
  task_id: string | null
  dispatch_id: string | null
  agent_handle: string | null
  orca_session_id: string | null
  status: string
  updated_at: string
}

type RefusalRow = {
  id: string
  run_id: string
  from_seat_id: string | null
  to_seat_id: string | null
  from_handle: string
  to_handle: string
  attempted_action: string
  expected_route: string
  reason: string
  created_at: string
}

const SEAT_BINDING_COLS =
  'run_id, seat_id, task_id, dispatch_id, agent_handle, orca_session_id, status, updated_at'

function toSeatBindingRecord(row: SeatBindingRow): SeatBindingRecord {
  return {
    runId: row.run_id,
    seatId: row.seat_id,
    taskId: row.task_id,
    dispatchId: row.dispatch_id,
    agentHandle: row.agent_handle,
    orcaSessionId: row.orca_session_id,
    status: toChartSeatLiveStatus(row.status),
    updatedAt: row.updated_at
  }
}

function toRefusalRecord(row: RefusalRow): ChartRefusalRecord {
  return {
    id: row.id,
    runId: row.run_id,
    fromSeatId: row.from_seat_id,
    toSeatId: row.to_seat_id,
    fromHandle: row.from_handle,
    toHandle: row.to_handle,
    attemptedAction: row.attempted_action,
    expectedRoute: row.expected_route,
    reason: row.reason,
    createdAt: row.created_at
  }
}

function upsertSeatBinding(
  this: OrchestrationDb,
  input: UpsertSeatBindingInput
): SeatBindingRecord {
  this.db
    .prepare(
      `INSERT INTO orchestration_seat_bindings (
         run_id, seat_id, task_id, dispatch_id, agent_handle, orca_session_id, status, updated_at
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(run_id, seat_id) DO UPDATE SET
         task_id = excluded.task_id,
         dispatch_id = excluded.dispatch_id,
         agent_handle = excluded.agent_handle,
         orca_session_id = excluded.orca_session_id,
         status = excluded.status,
         updated_at = datetime('now')`
    )
    .run(
      input.runId,
      input.seatId,
      input.taskId ?? null,
      input.dispatchId ?? null,
      input.agentHandle ?? null,
      input.orcaSessionId ?? null,
      input.status
    )
  const row = this.db
    .prepare(
      `SELECT ${SEAT_BINDING_COLS} FROM orchestration_seat_bindings WHERE run_id = ? AND seat_id = ?`
    )
    .get(input.runId, input.seatId)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: row was just upserted.
  return toSeatBindingRecord(row as SeatBindingRow)
}

function listSeatBindings(this: OrchestrationDb, runId: string): SeatBindingRecord[] {
  const rows = this.db
    .prepare(
      `SELECT ${SEAT_BINDING_COLS} FROM orchestration_seat_bindings WHERE run_id = ? ORDER BY rowid ASC`
    )
    .all(runId)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: column list matches SeatBindingRow.
  return (rows as SeatBindingRow[]).map(toSeatBindingRecord)
}

function getSeatBinding(
  this: OrchestrationDb,
  runId: string,
  seatId: string
): SeatBindingRecord | null {
  const row = this.db
    .prepare(
      `SELECT ${SEAT_BINDING_COLS} FROM orchestration_seat_bindings WHERE run_id = ? AND seat_id = ?`
    )
    .get(runId, seatId)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: column list matches SeatBindingRow.
  return row ? toSeatBindingRecord(row as SeatBindingRow) : null
}

function findSeatByIdentity(
  this: OrchestrationDb,
  runId: string,
  identity: SeatIdentityLookup
): SeatBindingRecord | null {
  const lookups: readonly (readonly [string, string | null | undefined])[] = [
    ['dispatch_id', identity.dispatchId],
    ['orca_session_id', identity.orcaSessionId],
    ['agent_handle', identity.agentHandle]
  ]
  for (const [column, value] of lookups) {
    if (!value) {
      continue
    }
    const row = this.db
      .prepare(
        `SELECT ${SEAT_BINDING_COLS} FROM orchestration_seat_bindings
         WHERE run_id = ? AND ${column} = ?
         ORDER BY rowid DESC LIMIT 1`
      )
      .get(runId, value)
    if (row) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: column list matches SeatBindingRow.
      return toSeatBindingRecord(row as SeatBindingRow)
    }
  }
  if (identity.dispatchId) {
    const dispatchRow = this.db
      .prepare('SELECT task_id FROM dispatch_contexts WHERE id = ? AND run_id = ?')
      .get(identity.dispatchId, runId)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: explicit single-column select.
    const taskId = (dispatchRow as { task_id: string } | undefined)?.task_id
    if (taskId) {
      const byTask = this.db
        .prepare(
          `SELECT ${SEAT_BINDING_COLS} FROM orchestration_seat_bindings
           WHERE run_id = ? AND task_id = ?
             AND dispatch_id IS NULL AND agent_handle IS NULL AND orca_session_id IS NULL
           ORDER BY rowid DESC LIMIT 1`
        )
        .get(runId, taskId)
      if (byTask) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: column list matches SeatBindingRow.
        return toSeatBindingRecord(byTask as SeatBindingRow)
      }
    }
  }
  return null
}

function recordChartRefusal(
  this: OrchestrationDb,
  input: RecordChartRefusalInput
): ChartRefusalRecord {
  const id = generateId('cref')
  this.db
    .prepare(
      `INSERT INTO orchestration_chart_refusals (
         id, run_id, from_seat_id, to_seat_id, from_handle, to_handle, attempted_action, expected_route, reason
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      input.runId,
      input.fromSeatId ?? null,
      input.toSeatId ?? null,
      input.fromHandle,
      input.toHandle,
      input.attemptedAction,
      input.expectedRoute,
      input.reason
    )
  const row = this.db
    .prepare(
      `SELECT id, run_id, from_seat_id, to_seat_id, from_handle, to_handle, attempted_action, expected_route, reason, created_at
       FROM orchestration_chart_refusals WHERE id = ?`
    )
    .get(id)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: row was just inserted.
  return toRefusalRecord(row as RefusalRow)
}

function listChartRefusals(
  this: OrchestrationDb,
  runId: string,
  limit = 100
): ChartRefusalRecord[] {
  const boundedLimit = Math.max(1, Math.min(Math.trunc(limit), 500))
  const rows = this.db
    .prepare(
      `SELECT id, run_id, from_seat_id, to_seat_id, from_handle, to_handle, attempted_action, expected_route, reason, created_at
       FROM orchestration_chart_refusals
       WHERE run_id = ?
       ORDER BY created_at DESC, rowid DESC
       LIMIT ?`
    )
    .all(runId, boundedLimit)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: column list matches RefusalRow.
  return (rows as RefusalRow[]).map(toRefusalRecord)
}

export function attachChartRunStateStore(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    upsertSeatBinding,
    listSeatBindings,
    getSeatBinding,
    findSeatByIdentity,
    recordChartRefusal,
    listChartRefusals
  })
  attachPipelineStageStateStore(ctor)
}
