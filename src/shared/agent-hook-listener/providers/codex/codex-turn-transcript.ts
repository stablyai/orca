import type { AgentTurnFailure } from '../../../agent-status/lifecycle/main-agent-status'
import { codexSubagentPathLabel } from './codex-agent-path'
import { type JsonRecord, record } from './codex-rollout-jsonl-format'
import { SAFE_THREAD_ID } from './codex-rollout-paths'

/** The last report can trail a rejection by the request that went over, so a window this full counts as the spent one. */
const NEARLY_SPENT_PERCENT = 90
const SAFE_ERROR_CODE = /^[a-z][a-z0-9_]{0,63}$/

export type CodexRolloutRateLimitWindow = { usedPercent: number; resetsAt?: number }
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
  return { usedPercent: win.used_percent, ...(resetsAt !== undefined && { resetsAt }) }
}

export function mergeCodexRolloutRateLimits(
  current: CodexRolloutRateLimitsSnapshot | undefined,
  recordValue: JsonRecord
): CodexRolloutRateLimitsSnapshot | undefined {
  const payload = recordValue.type === 'event_msg' ? record(recordValue.payload) : undefined
  const limits = payload?.type === 'token_count' ? record(payload.rate_limits) : undefined
  if (!limits || (limits.limit_id != null && limits.limit_id !== 'codex')) {
    return current
  }
  const primary = readRateLimitWindow(limits.primary)
  const secondary = readRateLimitWindow(limits.secondary)
  return primary === undefined && secondary === undefined
    ? current
    : {
        ...current,
        ...(primary !== undefined && { primary }),
        ...(secondary !== undefined && { secondary })
      }
}

/** The windows a usage-limit rejection spent, from Codex's last report (resets in epoch seconds).
 *  A window that reset at or before `resetBefore` cannot be the one that rejected. */
export function codexSpentRateLimitWindows<T extends { usedPercent: number; resetsAt?: unknown }>(
  windows: readonly T[],
  resetBefore: number
): T[] {
  const live = windows.filter(
    (w) => typeof w.resetsAt !== 'number' || w.resetsAt * 1000 > resetBefore
  )
  const fullest = Math.max(-1, ...live.map((w) => w.usedPercent))
  const threshold = fullest >= 100 ? 100 : fullest >= NEARLY_SPENT_PERCENT ? fullest : Infinity
  return live.filter((w) => w.usedPercent >= threshold)
}

export function codexRolloutRateLimitResetsAt(
  snapshot: CodexRolloutRateLimitsSnapshot | undefined,
  referenceNow: number
): number | undefined {
  const spent = codexSpentRateLimitWindows(
    [snapshot?.primary, snapshot?.secondary].filter((w) => w != null),
    referenceNow
  )
  const resets = spent.flatMap((w) => (typeof w.resetsAt === 'number' ? [w.resetsAt * 1000] : []))
  return resets.length > 0 && resets.length === spent.length ? Math.max(...resets) : undefined
}

/** A root turn Codex's own goal started, and whether it recorded a goal change of its own. */
export type CodexGoalTurn = { turnId: string; goalChanged: boolean }

/** Codex never records the usage limit stopping a goal, so a goal-started turn that changed no goal
 *  itself stands for it: the limit moves an active goal to usage-limited. */
export function trackCodexGoalTurn(
  turn: CodexGoalTurn | undefined,
  recordValue: JsonRecord
): CodexGoalTurn | undefined {
  const payload = record(recordValue.payload)
  if (
    recordValue.type === 'event_msg' &&
    (payload?.type === 'task_started' || payload?.type === 'turn_started')
  ) {
    const turnId = typeof payload.turn_id === 'string' ? payload.turn_id.trim() : ''
    return record(payload.turn_attribution)?.turn_trigger === 'goal' && turnId
      ? { turnId, goalChanged: false }
      : undefined
  }
  return turn && isCodexGoalChangeRecord(recordValue) ? { ...turn, goalChanged: true } : turn
}

/** A goal set, a user's /goal instruction (pause, clear), or the agent's own update_goal call. */
export function isCodexGoalChangeRecord(recordValue: JsonRecord): boolean {
  const payload = record(recordValue.payload)
  if (recordValue.type === 'event_msg') {
    return payload?.type === 'thread_goal_updated'
  }
  if (recordValue.type !== 'response_item') {
    return false
  }
  if (payload?.type === 'function_call') {
    return payload.name === 'update_goal'
  }
  const kinds = record(payload?.internal_chat_message_metadata_passthrough)?.content_item_kinds
  return Array.isArray(kinds) && kinds.includes('user.goal')
}

/** Whether the rollout still ends at a usage-limit cut with no goal change or turn after it, so a
 *  goal the cut stopped is still stopped. */
export function codexRolloutEndsAtLimitCut(records: readonly JsonRecord[]): boolean {
  let cut = false
  for (const recordValue of records) {
    const payload = recordValue.type === 'event_msg' ? record(recordValue.payload) : undefined
    if (payload?.type === 'task_complete' || payload?.type === 'turn_complete') {
      cut =
        readCodexRolloutErrorCode(record(payload.error)?.codex_error_info) ===
        'usage_limit_exceeded'
    } else if (
      payload?.type === 'task_started' ||
      payload?.type === 'turn_started' ||
      isCodexGoalChangeRecord(recordValue)
    ) {
      cut = false
    }
  }
  return cut
}

const readCodexRolloutErrorCode = (value: unknown): string | undefined => {
  const code = typeof value === 'string' ? value : Object.keys(record(value) ?? {})[0]
  return code && SAFE_ERROR_CODE.test(code) ? code : undefined
}

export function readTurnEnd(
  recordValue: JsonRecord,
  rateLimits?: CodexRolloutRateLimitsSnapshot,
  goalTurn?: CodexGoalTurn
): CodexTurnEnd | undefined {
  const payload = recordValue.type === 'event_msg' ? record(recordValue.payload) : undefined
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
  const message = typeof errorObj?.message === 'string' ? errorObj.message.trim() : ''
  const recordTime =
    typeof recordValue.timestamp === 'string' ? Date.parse(recordValue.timestamp) : Number.NaN
  const resetsAt =
    error === 'usage_limit_exceeded'
      ? codexRolloutRateLimitResetsAt(
          rateLimits,
          Number.isFinite(recordTime) ? recordTime : Date.now()
        )
      : undefined
  const goalStopped =
    error === 'usage_limit_exceeded' && goalTurn?.turnId === turnId && !goalTurn.goalChanged
  return {
    turnId,
    end: 'failed',
    failure: {
      error,
      ...(message && { message }),
      ...(resetsAt !== undefined && { resetsAt }),
      ...(goalStopped && { goalStopped: true })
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
