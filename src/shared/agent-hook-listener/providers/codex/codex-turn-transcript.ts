import {
  usageLimitFromBlockers,
  usageLimitResetsAt
} from '../../../agent-session/failures/agent-session-usage-limit'
import type { AgentTurnFailure } from '../../../agent-status/lifecycle/main-agent-status'
import { codexSubagentPathLabel } from './codex-agent-path'
import { type JsonRecord, record } from './codex-rollout-jsonl-format'
import { SAFE_THREAD_ID } from './codex-rollout-paths'

/** The last report can trail a rejection by the request that went over, so a window this full counts as the spent one. */
const NEARLY_SPENT_PERCENT = 90
const SAFE_ERROR_CODE = /^[a-z][a-z0-9_]{0,63}$/

export type CodexRateLimitWindow = { usedPercent?: unknown; resetsAt?: unknown; minutes?: unknown }
export type CodexRolloutRateLimitsSnapshot = {
  primary?: CodexRateLimitWindow | null
  secondary?: CodexRateLimitWindow | null
  planType?: unknown
  reached?: unknown
  /** When Codex wrote the last report. */
  reportedAt?: number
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

function mergeRateLimitWindow(
  current: CodexRateLimitWindow | null | undefined,
  value: unknown
): CodexRateLimitWindow | null | undefined {
  if (value === null) {
    return null
  }
  const win = record(value)
  return win
    ? {
        ...current,
        ...(Number.isFinite(win.used_percent) && { usedPercent: win.used_percent }),
        ...((win.window_minutes === null || Number.isFinite(win.window_minutes)) && {
          minutes: win.window_minutes
        }),
        ...((win.resets_at === null || Number.isFinite(win.resets_at)) && {
          resetsAt: win.resets_at
        })
      }
    : current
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
  const primary = mergeRateLimitWindow(current?.primary, limits.primary)
  const secondary = mergeRateLimitWindow(current?.secondary, limits.secondary)
  const reportedAt =
    typeof recordValue.timestamp === 'string' ? Date.parse(recordValue.timestamp) : Number.NaN
  return {
    ...current,
    ...(primary !== undefined && { primary }),
    ...(secondary !== undefined && { secondary }),
    ...(limits.plan_type != null && { planType: limits.plan_type }),
    ...('rate_limit_reached_type' in limits && { reached: limits.rate_limit_reached_type }),
    ...(Number.isFinite(reportedAt) && { reportedAt })
  }
}

/** The windows a usage-limit rejection spent, from Codex's last report (resets in epoch seconds).
 *  A window that reset at or before `resetBefore` cannot be the one that rejected. */
export function codexSpentRateLimitWindows<T extends { usedPercent: number; resetsAt?: unknown }>(
  windows: readonly T[],
  resetBefore: number
): T[] {
  const live = windows.filter(
    (w) =>
      typeof w.resetsAt !== 'number' ||
      !Number.isFinite(w.resetsAt) ||
      w.resetsAt <= 0 ||
      w.resetsAt * 1000 > resetBefore
  )
  const fullest = Math.max(-1, ...live.map((w) => w.usedPercent))
  const threshold = fullest >= 100 ? 100 : fullest >= NEARLY_SPENT_PERCENT ? fullest : Infinity
  return live.filter((w) => w.usedPercent >= threshold)
}

export function codexUsageLimitFromSnapshot(
  snapshot: CodexRolloutRateLimitsSnapshot,
  at: number,
  textReset?: number
) {
  const monthly = snapshot.planType === 'free' || snapshot.planType === 'go'
  const windows = [
    [snapshot.primary, monthly ? 43200 : 300],
    [snapshot.secondary, 10080]
  ] as const
  const spent = codexSpentRateLimitWindows(
    windows.flatMap(([window, fallback]) =>
      typeof window?.usedPercent === 'number' && Number.isFinite(window.usedPercent)
        ? [{ ...window, usedPercent: window.usedPercent, minutes: window.minutes ?? fallback }]
        : []
    ),
    at
  )
  const credits =
    snapshot.reached === 'workspace_owner_credits_depleted' ||
    snapshot.reached === 'workspace_member_credits_depleted'
  const count = spent.length + Number(credits)
  const windowsSpent = spent.map(({ minutes, resetsAt }) => ({
    provider: 'codex',
    scope: 'window',
    minutes,
    resetsAt:
      (typeof resetsAt === 'number' ? usageLimitResetsAt(resetsAt * 1000, at) : undefined) ??
      (count === 1 ? textReset : undefined)
  }))
  const blockers = credits
    ? [...windowsSpent, { provider: 'codex', scope: 'credits' }]
    : windowsSpent
  const exact = usageLimitFromBlockers(blockers)
  if (exact) {
    return exact
  }
  const resets = windowsSpent.flatMap(({ resetsAt }) => (resetsAt === undefined ? [] : [resetsAt]))
  const resetsAt =
    count === 0 ? textReset : resets.length === count ? Math.max(...resets) : undefined
  return resetsAt !== undefined ? { resetsAt } : count ? {} : undefined
}

const readCodexRolloutErrorCode = (value: unknown): string | undefined => {
  const code = typeof value === 'string' ? value : Object.keys(record(value) ?? {})[0]
  return code && SAFE_ERROR_CODE.test(code) ? code : undefined
}

export function readTurnEnd(
  recordValue: JsonRecord,
  rateLimits?: CodexRolloutRateLimitsSnapshot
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
  const usageLimit =
    error === 'usage_limit_exceeded' && rateLimits
      ? codexUsageLimitFromSnapshot(
          rateLimits,
          Number.isFinite(recordTime) ? recordTime : Date.now()
        )
      : undefined
  return {
    turnId,
    end: 'failed',
    failure: {
      error,
      ...(message && { message }),
      ...(usageLimit && { usageLimit }),
      ...(usageLimit?.resetsAt !== undefined && { resetsAt: usageLimit.resetsAt })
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
