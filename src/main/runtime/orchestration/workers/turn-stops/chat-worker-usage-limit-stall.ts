import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow } from '../../db/orchestration-records'
import { parseDispatchUtcMs } from '../../db/messages/dispatch-read-mail'
import { readWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import { dispatchReportMailbox } from '../reports/dispatch-report-mailbox'
import { lastUsageLimitReport } from './chat-worker-error-escalation'
import {
  sendWorkerReport,
  stopReportId,
  type WorkerTurnStopReportDeps
} from './worker-turn-stop-report'

/** Past the continue its escalation promised, a still-held worker's coordinator hears once more. */
export const USAGE_LIMIT_STALL_MARGIN_MS = 15 * 60_000
/** With no time to promise, the coordinator hears again this long after the stop. */
export const USAGE_LIMIT_UNKNOWN_RESET_STALL_MS = 30 * 60_000
// setTimeout's ceiling; a later deadline re-arms when it fires.
const MAX_TIMER_MS = 2 ** 31 - 1

export type UsageLimitStallDeps = WorkerTurnStopReportDeps & {
  setTimer: (run: () => void, delayMs: number) => { cancel: () => void }
  now: () => number
}

type UsageLimitStall = {
  dispatch: DispatchContextRow
  from: string
  /** The escalation that promised the continue: one stall report per escalation. */
  report: string
  since: number
  due: number
  error: string
  resetsAt?: number
}

const isoMs = (value: unknown): number | undefined => {
  const ms = typeof value === 'string' ? Date.parse(value) : Number.NaN
  return Number.isFinite(ms) ? ms : undefined
}

/** The worker is still at rest on a failed request, its coordinator's last news is Orca's promise to
 *  continue it, and nothing was sent to it since. Null once it resumed, reported, or was stopped. */
export function readUsageLimitStall(
  db: OrchestrationDb,
  dispatchId: string
): UsageLimitStall | null {
  const dispatch = db.getDispatchContextById(dispatchId)
  if (
    (dispatch?.status !== 'pending' && dispatch?.status !== 'dispatched') ||
    db.isWorkerStopRequested(dispatchId)
  ) {
    return null
  }
  const presence = readWorkerPresence(db, dispatchId)
  if (presence?.presence !== 'resting' || !presence.fence?.startsWith('request:')) {
    return null
  }
  const sender = db.db
    .prepare(
      `SELECT from_handle FROM messages WHERE to_handle = ? AND json_valid(payload)
         AND json_extract(payload, '$.dispatchId') = ?
         AND json_extract(payload, '$.failureKind') = 'usageLimitReached'
         ORDER BY sequence DESC LIMIT 1`
    )
    .get(dispatchReportMailbox(db, dispatch), dispatchId)
  const from = typeof sender?.from_handle === 'string' ? sender.from_handle : null
  const report = from ? lastUsageLimitReport(db, dispatch, from) : null
  // A stall report carries no promise, so it never arms another.
  if (!from || !report || report.payload.orcaContinues !== true) {
    return null
  }
  const since = parseDispatchUtcMs(report.createdAt)
  if (!Number.isFinite(since)) {
    return null
  }
  const promised = isoMs(report.payload.continuesAt) ?? isoMs(report.payload.resetsAt)
  const resetsAt = isoMs(report.payload.resetsAt)
  return {
    dispatch,
    from,
    report: report.id,
    since,
    due:
      promised !== undefined
        ? promised + USAGE_LIMIT_STALL_MARGIN_MS
        : since + USAGE_LIMIT_UNKNOWN_RESET_STALL_MS,
    error: typeof report.payload.error === 'string' ? report.payload.error : 'Usage limit reached',
    ...(resetsAt !== undefined ? { resetsAt } : {})
  }
}

/** The one stall report for its escalation; its stable id makes a resend, after a restart too, a no-op. */
export function sendUsageLimitStall(
  db: OrchestrationDb,
  stall: UsageLimitStall,
  deps: WorkerTurnStopReportDeps
): boolean {
  const { dispatch, error, since, resetsAt } = stall
  return sendWorkerReport(
    db,
    { kind: 'local', dispatch },
    {
      from: stall.from,
      reason: 'errored',
      lastOutput: undefined,
      requestError: {
        text: error,
        kind: 'usageLimitReached',
        usageLimit: { stalledSince: since, ...(resetsAt !== undefined ? { resetsAt } : {}) },
        facts: {
          // Keeps a repeat limit quiet: the coordinator now knows Orca could not continue it.
          failureKind: 'usageLimitReached',
          error,
          stalledSince: new Date(since).toISOString(),
          ...(resetsAt !== undefined ? { resetsAt: new Date(resetsAt).toISOString() } : {})
        }
      }
    },
    stopReportId(dispatch.id, `usage-limit-stall:${stall.report}`),
    deps
  )
}

/** One timer per held chat worker, to the deadline its usage-limit escalation set; what is true when
 *  it fires decides. Armed when the escalation goes out and again after a restart. */
export class ChatWorkerUsageLimitStalls {
  private readonly armed = new Map<string, { report: string; cancel: () => void }>()

  constructor(private readonly deps: UsageLimitStallDeps) {}

  arm = (dispatchId: string): void => {
    try {
      const db = this.deps.getDb()
      const stall = db ? readUsageLimitStall(db, dispatchId) : null
      const armed = this.armed.get(dispatchId)
      if (armed && armed.report === stall?.report) {
        return
      }
      armed?.cancel()
      this.armed.delete(dispatchId)
      if (!stall) {
        return
      }
      const delay = Math.min(MAX_TIMER_MS, Math.max(0, stall.due - this.deps.now()))
      const timer = this.deps.setTimer(() => this.fire(dispatchId, stall.report), delay)
      this.armed.set(dispatchId, { report: stall.report, cancel: timer.cancel })
    } catch (error) {
      console.warn('[orchestration] arming a usage-limit stall failed', dispatchId, error)
    }
  }

  private fire(dispatchId: string, report: string): void {
    this.armed.delete(dispatchId)
    try {
      const db = this.deps.getDb()
      const stall = db ? readUsageLimitStall(db, dispatchId) : null
      if (!db || !stall || stall.report !== report) {
        return
      }
      if (stall.due > this.deps.now()) {
        this.arm(dispatchId)
        return
      }
      sendUsageLimitStall(db, stall, this.deps)
    } catch (error) {
      console.warn('[orchestration] reporting a usage-limit stall failed', dispatchId, error)
    }
  }
}

function unrefTimer(run: () => void, delayMs: number): { cancel: () => void } {
  const timer = setTimeout(run, delayMs)
  timer.unref?.()
  return { cancel: () => clearTimeout(timer) }
}

/** One stall timer set on this process's clock; `deps` is read once, at the first arm. */
export function armUsageLimitStalls(
  deps: () => WorkerTurnStopReportDeps
): (dispatchId: string) => void {
  let stalls: ChatWorkerUsageLimitStalls | undefined
  return (dispatchId) => {
    stalls ??= new ChatWorkerUsageLimitStalls({ ...deps(), setTimer: unrefTimer, now: Date.now })
    stalls.arm(dispatchId)
  }
}
