import { codexSubagentPathLabel } from './codex-agent-path'
import { type JsonRecord, record } from './codex-rollout-jsonl-format'
import { SAFE_THREAD_ID } from './codex-rollout-paths'
import {
  normalizeOptionalField,
  AGENT_STATUS_MAX_FIELD_LENGTH
} from '../../../agent-status/contracts/agent-status-field-normalization'
import type { AgentTurnFailure } from '../../../agent-status/lifecycle/main-agent-status'

export type CodexTranscriptTurn = {
  turnId?: string
  interrupted: boolean
}

/** The root rollout, rather than a terminal key or painted notice, confirms cancellation. */
export function reconcileCodexTranscriptTurn(
  turn: CodexTranscriptTurn,
  records: readonly JsonRecord[]
): void {
  for (const item of records) {
    if (item.type !== 'event_msg') {
      continue
    }
    const payload = record(item.payload)
    if (!payload) {
      continue
    }
    const turnId = typeof payload.turn_id === 'string' ? payload.turn_id : undefined
    if (payload.type === 'task_started' || payload.type === 'turn_started') {
      turn.turnId = turnId
      turn.interrupted = false
    } else if (!turnId || !turn.turnId || turnId === turn.turnId) {
      if (payload.type === 'turn_aborted' && payload.reason === 'interrupted') {
        turn.interrupted = true
      } else if (payload.type === 'task_complete' || payload.type === 'turn_complete') {
        turn.interrupted = false
      }
    }
  }
}

/** Read model from child turn_context; it may differ from the parent’s. */
export function readChildModel(records: JsonRecord[]): string | undefined {
  let model: string | undefined
  for (const recordValue of records) {
    if (recordValue.type !== 'turn_context') {
      continue
    }
    const payload = record(recordValue.payload)
    const value = typeof payload?.model === 'string' ? payload.model.trim() : ''
    if (value) {
      model = value
    }
  }
  return model
}

export type CodexTranscriptTurnEnd =
  | { end: 'completed' }
  | { end: 'failed'; failure?: AgentTurnFailure }

export function readTurnEnd(
  recordValue: JsonRecord
): (CodexTranscriptTurnEnd & { turnId: string }) | undefined {
  if (recordValue.type !== 'event_msg') {
    return undefined
  }
  const payload = record(recordValue.payload)
  const turnId = typeof payload?.turn_id === 'string' ? payload.turn_id.trim() : ''
  if ((payload?.type !== 'task_complete' && payload?.type !== 'turn_complete') || !turnId) {
    return undefined
  }
  if (payload.error == null) {
    return { turnId, end: 'completed' }
  }
  const error = record(payload.error)
  const info = error?.codex_error_info ?? error?.codexErrorInfo
  const kind = normalizeOptionalField(
    typeof info === 'string' ? info : Object.keys(record(info) ?? {})[0],
    128
  )
  const message = normalizeOptionalField(error?.message, AGENT_STATUS_MAX_FIELD_LENGTH)
  return {
    turnId,
    end: 'failed',
    ...(kind ? { failure: { error: kind, ...(message ? { message } : {}) } } : {})
  }
}

/** The child's turn after these records; undefined when they hold no turn boundary. */
export function childTurnState(
  records: JsonRecord[],
  interruptEndsTurn = false
): 'running' | 'ended' | undefined {
  let turn: 'running' | 'ended' | undefined
  for (const recordValue of records) {
    if (recordValue.type !== 'event_msg') {
      continue
    }
    const payload = record(recordValue.payload)
    if (payload?.type === 'task_started') {
      turn = 'running'
    } else if (
      payload?.type === 'task_complete' ||
      (interruptEndsTurn && payload?.type === 'turn_aborted' && payload.reason === 'interrupted')
    ) {
      turn = 'ended'
    }
  }
  return turn
}

export type CodexSubagentActivityRecord = {
  id: string
  description?: string
  kind: 'started' | 'interacted' | 'interrupted'
  startedAt: number
  occurredAt?: number
  fromItem: boolean
}

function readFiniteMs(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

export function readCodexSubagentActivity(
  recordValue: JsonRecord
): CodexSubagentActivityRecord | undefined {
  if (recordValue.type !== 'event_msg') {
    return undefined
  }
  const payload = record(recordValue.payload)
  // Paginated-history rollouts persist activity only as items.
  const item = payload?.type === 'item_completed' ? record(payload.item) : undefined
  const activity =
    payload?.type === 'sub_agent_activity'
      ? payload
      : item?.type === 'SubAgentActivity'
        ? item
        : undefined
  if (!activity) {
    return undefined
  }
  const id = typeof activity.agent_thread_id === 'string' ? activity.agent_thread_id.trim() : ''
  const rawKind = typeof activity.kind === 'string' ? activity.kind.toLowerCase() : ''
  if (
    !SAFE_THREAD_ID.test(id) ||
    (rawKind !== 'started' && rawKind !== 'interacted' && rawKind !== 'interrupted')
  ) {
    return undefined
  }
  const occurredAtMs = readFiniteMs(activity.occurred_at_ms)
  const recordTime =
    typeof recordValue.timestamp === 'string' ? Date.parse(recordValue.timestamp) : Number.NaN
  const occurredAt =
    occurredAtMs ??
    readFiniteMs(payload?.completed_at_ms) ??
    readFiniteMs(payload?.started_at_ms) ??
    (Number.isFinite(recordTime) ? recordTime : undefined)
  return {
    id,
    description:
      codexSubagentPathLabel(
        typeof activity.agent_path === 'string' ? activity.agent_path : null
      ) ?? undefined,
    kind: rawKind,
    startedAt: occurredAtMs ?? Date.now(),
    occurredAt,
    fromItem: activity === item
  }
}
