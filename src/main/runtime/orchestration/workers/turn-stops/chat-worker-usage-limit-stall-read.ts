import type { OrchestrationDb } from '../../db/orchestration-db'
import { parseDispatchUtcMs } from '../../db/messages/dispatch-read-mail'
import {
  readWorkerPresence,
  type WorkerPresenceRow
} from '../../db/worker-presence/worker-presence-store'
import { presenceReportId } from './worker-turn-stop-report'
import { isPassiveUsageLimit, type PassiveUsageLimitOrigin } from './chat-worker-usage-limit-read'
import {
  heldTurn,
  isOpen,
  isoMs,
  parsePayload,
  stallReportId,
  type UsageLimitStall
} from './chat-worker-usage-limit-stall-report'

/** Past the continue its escalation promised, a still-held worker's coordinator hears once more. */
export const USAGE_LIMIT_STALL_MARGIN_MS = 15 * 60_000
/** With no time to promise, the coordinator hears again this long after the stop. */
export const USAGE_LIMIT_UNKNOWN_RESET_STALL_MS = 30 * 60_000
/** After a start, Orca's continue sweep gets its first passes before a passed deadline fires. */
export const USAGE_LIMIT_STALL_STARTUP_GRACE_MS = 2 * 60_000
/** After a start, a continue Orca still has due holds the reminder back this long at most: its sweep
 *  sends a few per pass, so a fleet freed by one reset takes minutes. */
export const USAGE_LIMIT_STALL_STARTUP_DEFER_MS = 10 * 60_000
/** A reminder naming a later continue is the next promise. Orca chains at most 5 continues of one
 *  limit (USAGE_LIMIT_CONTINUE_CHAIN_LIMIT); the reminder at this cap is worded as the last. */
export const MAX_PROMISES = 8

/** The worker is still at rest on a failed request, and Orca promised to continue it (recorded
 *  passively in worker_presence or, from an earlier build / unscheduled continue, in its escalation).
 *  Mail to it waits behind the limit (readFailedTurnHold), so only the worker resuming, stopping or
 *  settling ends this. Every read is by id. */
export function readUsageLimitStall(
  db: OrchestrationDb,
  dispatchId: string
): UsageLimitStall | null {
  const presence = readWorkerPresence(db, dispatchId)
  if (presence?.presence !== 'resting' || !presence.fence?.startsWith('request:')) {
    return null
  }
  const dispatch = db.getDispatchContextById(dispatchId)
  if (!isOpen(dispatch) || db.isWorkerStopRequested(dispatchId)) {
    return null
  }
  const initial = readInitialPromise(db, dispatchId, presence)
  if (!initial) {
    return null
  }
  let promise = initial.promise
  let promised = initial.promised
  const { from, since, error } = initial
  let due =
    promised !== undefined
      ? promised + USAGE_LIMIT_STALL_MARGIN_MS
      : since + USAGE_LIMIT_UNKNOWN_RESET_STALL_MS
  // A reminder that set its own next reminder promised once more; one that did not was the last.
  let links = 0
  for (; ; links += 1) {
    const reminder = db.getMessageById(stallReportId(dispatchId, promise))
    if (!reminder) {
      break
    }
    const next = parsePayload(reminder.payload)
    const remindAt = isoMs(next?.remindAt)
    if (remindAt === undefined || links >= MAX_PROMISES) {
      return null
    }
    promise = reminder.id
    promised = isoMs(next?.continuesAt) ?? promised
    due = remindAt
  }
  const turn = heldTurn(presence.fence)
  return {
    dispatch,
    from,
    report: promise,
    since,
    ...(promised !== undefined ? { promised } : {}),
    due,
    error,
    links,
    ...(initial.passive && links === 0 ? { passive: true } : {}),
    ...(turn ? { turn } : {})
  }
}

type InitialUsageLimitPromise = {
  promise: string
  from: string
  since: number
  promised?: number
  error: string
  passive: boolean
}

/** Reads the original passive hold promise from either a resting passive hold or a working carry-over. */
export function extractPassiveUsageLimitOrigin(
  dispatchId: string,
  presence: WorkerPresenceRow
): PassiveUsageLimitOrigin | null {
  const parsed = parsePayload(presence.report)
  const carried = parseOrigin(parsed?.usageLimitHoldOrigin)
  if (carried) {
    return carried
  }
  const requestError = asRecord(parsed?.requestError)
  const usageLimit = asRecord(requestError?.usageLimit)
  if (requestError?.kind !== 'usageLimitReached' || !isPassiveUsageLimit(usageLimit)) {
    return null
  }
  const existing = parseOrigin(usageLimit.origin)
  if (existing) {
    return existing
  }
  const since = finiteMs(usageLimit.heldSince) ?? parseDispatchUtcMs(presence.updatedAt ?? null)
  if (since === undefined || !Number.isFinite(since)) {
    return null
  }
  return {
    promise: presenceReportId(dispatchId, presence.generation),
    since,
    promised: usageLimit.continuesAt,
    afterSeq: 0
  }
}

function parseOrigin(value: unknown): PassiveUsageLimitOrigin | null {
  const record = asRecord(value)
  const promised = finiteMs(record?.promised)
  if (
    !record ||
    typeof record.promise !== 'string' ||
    typeof record.since !== 'number' ||
    !Number.isFinite(record.since) ||
    promised === undefined ||
    typeof record.afterSeq !== 'number' ||
    !Number.isFinite(record.afterSeq)
  ) {
    return null
  }
  return {
    promise: record.promise,
    since: record.since,
    promised,
    afterSeq: record.afterSeq
  }
}

function readInitialPromise(
  db: OrchestrationDb,
  dispatchId: string,
  presence: WorkerPresenceRow
): InitialUsageLimitPromise | null {
  const passive = parsePayload(presence.report)
  const requestError = asRecord(passive?.requestError)
  const usageLimit = asRecord(requestError?.usageLimit)
  if (
    requestError?.kind === 'usageLimitReached' &&
    isPassiveUsageLimit(usageLimit) &&
    typeof passive?.from === 'string'
  ) {
    const origin = parseOrigin(usageLimit.origin)
    const since =
      origin?.since ??
      finiteMs(usageLimit.heldSince) ??
      parseDispatchUtcMs(presence.updatedAt ?? null)
    if (since === undefined || !Number.isFinite(since)) {
      return null
    }
    return {
      promise: origin?.promise ?? presenceReportId(dispatchId, presence.generation),
      from: passive.from,
      since,
      promised: origin?.promised ?? usageLimit.continuesAt,
      error: typeof requestError.text === 'string' ? requestError.text : 'Usage limit reached',
      passive: true
    }
  }
  if (presence.reportedGeneration === null) {
    return null
  }
  // Legacy or unscheduled escalation: the mailed report is still the promise.
  const report = db.getMessageById(presenceReportId(dispatchId, presence.reportedGeneration))
  const payload = parsePayload(report?.payload ?? null)
  const since = parseDispatchUtcMs(report?.created_at ?? null)
  if (
    !report ||
    payload?.failureKind !== 'usageLimitReached' ||
    payload.orcaContinues !== true ||
    !Number.isFinite(since)
  ) {
    return null
  }
  return {
    promise: report.id,
    from: report.from_handle,
    since,
    promised: isoMs(payload.continuesAt) ?? isoMs(payload.resetsAt),
    error: typeof payload.error === 'string' ? payload.error : 'Usage limit reached',
    passive: false
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? { ...value } : null
}

function finiteMs(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}
