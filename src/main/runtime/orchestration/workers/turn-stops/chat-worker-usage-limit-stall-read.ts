import type { OrchestrationDb } from '../../db/orchestration-db'
import { parseDispatchUtcMs } from '../../db/messages/dispatch-read-mail'
import { readWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import { presenceReportId } from './worker-turn-stop-report'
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

/** The setting can end reported request rests, never the fleet of working Dispatches. */
export function reportedRequestRestIds(db: OrchestrationDb): string[] {
  return db.db
    .prepare(
      `SELECT p.dispatch_id FROM worker_presence p INDEXED BY worker_presence_request_rest
         JOIN dispatch_contexts d ON d.id = p.dispatch_id
        WHERE p.presence = 'resting' AND p.fence GLOB 'request:*' AND p.reported_generation IS NOT NULL
          AND d.status IN ('pending', 'dispatched')`
    )
    .all()
    .flatMap((row) => (typeof row.dispatch_id === 'string' ? [row.dispatch_id] : []))
}

/** The worker is still at rest on a failed request, and the rest its coordinator last heard of is
 *  Orca's promise to continue it. Mail to it waits behind the limit (readFailedTurnHold), so only the
 *  worker resuming, stopping or settling ends this. Every read is by id. */
export function readUsageLimitStall(
  db: OrchestrationDb,
  dispatchId: string
): UsageLimitStall | null {
  const presence = readWorkerPresence(db, dispatchId)
  if (
    presence?.presence !== 'resting' ||
    !presence.fence?.startsWith('request:') ||
    presence.reportedGeneration === null
  ) {
    return null
  }
  const dispatch = db.getDispatchContextById(dispatchId)
  if (!isOpen(dispatch) || db.isWorkerStopRequested(dispatchId)) {
    return null
  }
  // A repeat limit Orca kept quiet left its rest unreported: the report is still the promise.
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
  let promise = report.id
  let promised = isoMs(payload.continuesAt) ?? isoMs(payload.resetsAt)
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
    from: report.from_handle,
    report: promise,
    since,
    ...(promised !== undefined ? { promised } : {}),
    due,
    passive: report.delivery_contract === 'audit_only',
    error: typeof payload.error === 'string' ? payload.error : 'Usage limit reached',
    links,
    ...(turn ? { turn } : {})
  }
}
