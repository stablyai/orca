import {
  isHeavyCommandKind,
  type HeavyCommandJob
} from '../../shared/host-workloads/heavy-command-types'
import type SyncDatabase from '../sqlite/sync-database'
import type { SqliteRow } from '../sqlite/sqlite-statement'

export const HEAVY_COMMAND_COLUMNS = `sequence, id, owner_pid, owner_started_at, owner_marker,
  process_pid, process_marker, kind, label, cwd, agent_session_id, terminal_handle, queued_at, started_at,
  state, lease_token, updated_at`

export type HeavyCommandRecord = {
  job: HeavyCommandJob
  ownerMarker: string | null
  processMarker: string | null
  leaseToken: string
  updatedAt: number
}

function number(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function nullableNumber(value: unknown): value is number | null {
  return value === null || number(value)
}

function nullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}

export function readHeavyCommandRecord(row: SqliteRow): HeavyCommandRecord {
  if (
    !number(row.sequence) ||
    !Number.isSafeInteger(row.sequence) ||
    typeof row.id !== 'string' ||
    !number(row.owner_pid) ||
    !Number.isSafeInteger(row.owner_pid) ||
    row.owner_pid < 1 ||
    !nullableNumber(row.owner_started_at) ||
    !nullableString(row.owner_marker) ||
    !nullableNumber(row.process_pid) ||
    !nullableString(row.process_marker) ||
    !isHeavyCommandKind(row.kind) ||
    typeof row.label !== 'string' ||
    typeof row.cwd !== 'string' ||
    !nullableString(row.agent_session_id) ||
    !nullableString(row.terminal_handle) ||
    !number(row.queued_at) ||
    !nullableNumber(row.started_at) ||
    (row.state !== 'queued' &&
      row.state !== 'starting' &&
      row.state !== 'running' &&
      row.state !== 'bypassed') ||
    typeof row.lease_token !== 'string' ||
    !number(row.updated_at)
  ) {
    throw new Error('The host command queue contains an unreadable record')
  }
  return {
    job: {
      id: row.id,
      sequence: row.sequence,
      ownerPid: row.owner_pid,
      ownerStartedAtMs: row.owner_started_at,
      processPid: row.process_pid,
      kind: row.kind,
      label: row.label,
      cwd: row.cwd,
      agentSessionId: row.agent_session_id,
      terminalHandle: row.terminal_handle,
      queuedAt: row.queued_at,
      startedAt: row.started_at,
      state: row.state,
      position: null
    },
    ownerMarker: row.owner_marker,
    processMarker: row.process_marker,
    leaseToken: row.lease_token,
    updatedAt: row.updated_at
  }
}

export function readHeavyCommandRecords(db: SyncDatabase): HeavyCommandRecord[] {
  return db
    .prepare(`SELECT ${HEAVY_COMMAND_COLUMNS} FROM heavy_command_jobs ORDER BY sequence`)
    .all()
    .map(readHeavyCommandRecord)
}
