import type { AgentTurnFailure } from '../../../agent-status/lifecycle/main-agent-status'
import { codexSubagentPathLabel } from './codex-agent-path'
import { type JsonRecord, record } from './codex-rollout-jsonl-format'
import { SAFE_THREAD_ID } from './codex-rollout-paths'

const NEARLY_SPENT_PERCENT = 90
const SAFE_ERROR_CODE = /^[a-z][a-z0-9_]{0,63}$/

export type CodexRolloutRateLimitWindow = {
  usedPercent: number
  resetsAt?: number
}

export type CodexRolloutRateLimitsSnapshot = {
  primary?: CodexRolloutRateLimitWindow | null
  secondary?: CodexRolloutRateLimitWindow | null
}

export type CodexTurnEnd = {
  turnId: string
  end: 'completed' | 'failed'
  failure?: AgentTurnFailure
}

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

function readRateLimitWindow(value: unknown): CodexRolloutRateLimitWindow | null | undefined {
  if (value === null) {
    return null
  }
  const win = record(value)
  if (!win || typeof win.used_percent !== 'number' || !Number.isFinite(win.used_percent)) {
    return undefined
  }
  const resetsAt =
    typeof win.resets_at === 'number' && Number.isFinite(win.resets_at) && win.resets_at > 0
      ? win.resets_at
      : undefined
  return { usedPercent: win.used_percent, ...(resetsAt !== undefined ? { resetsAt } : {}) }
}

/** Merge account-wide `token_count.rate_limits` into the rollout's latest snapshot. */
export function mergeCodexRolloutRateLimits(
  current: CodexRolloutRateLimitsSnapshot | undefined,
  recordValue: JsonRecord
): CodexRolloutRateLimitsSnapshot | undefined {
  if (recordValue.type !== 'event_msg') {
    return current
  }
  const payload = record(recordValue.payload)
  if (payload?.type !== 'token_count') {
    return current
  }
  const limits = record(payload.rate_limits)
  // Model-specific buckets do not describe the account's session or weekly limits.
  if (!limits || (limits.limit_id != null && limits.limit_id !== 'codex')) {
    return current
  }
  const primary = readRateLimitWindow(limits.primary)
  const secondary = readRateLimitWindow(limits.secondary)
  if (primary === undefined && secondary === undefined) {
    return current
  }
  return {
    ...current,
    ...(primary !== undefined ? { primary } : {}),
    ...(secondary !== undefined ? { secondary } : {})
  }
}

export function codexRolloutRateLimitResetsAt(
  snapshot: CodexRolloutRateLimitsSnapshot | undefined,
  referenceNow: number
): number | undefined {
  if (!snapshot) {
    return undefined
  }
  const reported = [snapshot.primary, snapshot.secondary].filter(
    (entry): entry is CodexRolloutRateLimitWindow => entry != null
  )
  if (reported.length === 0) {
    return undefined
  }
  const live = reported.filter(
    (entry) => typeof entry.resetsAt !== 'number' || entry.resetsAt * 1000 > referenceNow
  )
  const liveAtLimit = live.filter((entry) => entry.usedPercent >= 100)
  const fullest = live.length > 0 ? Math.max(...live.map((entry) => entry.usedPercent)) : -1
  const spent =
    liveAtLimit.length > 0
      ? liveAtLimit
      : fullest >= NEARLY_SPENT_PERCENT
        ? live.filter((entry) => entry.usedPercent >= fullest)
        : []
  const resets = spent.flatMap((entry) =>
    typeof entry.resetsAt === 'number' ? [entry.resetsAt * 1000] : []
  )
  return resets.length > 0 && resets.length === spent.length ? Math.max(...resets) : undefined
}

function readCodexRolloutErrorCode(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return SAFE_ERROR_CODE.test(value) ? value : undefined
  }
  const [variant] = Object.keys(record(value) ?? {})
  return variant && SAFE_ERROR_CODE.test(variant) ? variant : undefined
}

export function readTurnEnd(
  recordValue: JsonRecord,
  rateLimits?: CodexRolloutRateLimitsSnapshot
): CodexTurnEnd | undefined {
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
  const errorObj = record(payload.error)
  const error = readCodexRolloutErrorCode(errorObj?.codex_error_info)
  if (!error) {
    return { turnId, end: 'failed' }
  }
  const message =
    typeof errorObj?.message === 'string' && errorObj.message.trim()
      ? errorObj.message.trim()
      : undefined
  const recordTime =
    typeof recordValue.timestamp === 'string' ? Date.parse(recordValue.timestamp) : Number.NaN
  const resetsAt =
    error === 'usage_limit_exceeded'
      ? codexRolloutRateLimitResetsAt(
          rateLimits,
          Number.isFinite(recordTime) ? recordTime : Date.now()
        )
      : undefined
  return {
    turnId,
    end: 'failed',
    failure: {
      error,
      ...(message ? { message } : {}),
      ...(resetsAt !== undefined ? { resetsAt } : {})
    }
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
