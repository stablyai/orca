import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow } from '../../db/orchestration-records'
import {
  sendWorkerReport,
  stopReportId,
  type WorkerTurnStopReportDeps
} from './worker-turn-stop-report'

/** A held worker's reminder as it stands: what it is owed, and when. */
export type UsageLimitStall = {
  dispatch: DispatchContextRow
  from: string
  /** The escalation that promised the continue: one stall report per escalation. */
  report: string
  since: number
  promised?: number
  due: number
  error: string
  /** Reminders already sent for this hold. */
  links: number
  /** The turn the worker is held on now, which a quiet repeat limit may have replaced. */
  turn?: { sessionId: string; turnItemId: string }
}

/** One reminder per promise: its id is derived from the promise it follows. */
export const stallReportId = (dispatchId: string, report: string) =>
  stopReportId(dispatchId, `usage-limit-stall:${report}`)

/** What Orca's continue scheduler says now, as the reminder tells it. */
export type StallOutlook = {
  /** A later continue Orca scheduled meanwhile, so the coordinator can choose to wait for it. */
  later: number | undefined
  /** Orca still plans a continue: when the next reminder is due if it never comes. */
  remindAt: number | undefined
  /** A person cancelled the automatic continue. */
  cancelled: true | undefined
  /** Orca may still continue it but could not say when (an unloaded chat, an account awaiting
   *  room, an unreadable schedule): the reminder says so and is the last. */
  unconfirmed: true | undefined
}

/** The stall report for its promise; its stable id makes a resend, after a restart too, a no-op. */
export function sendUsageLimitStall(
  db: OrchestrationDb,
  stall: UsageLimitStall,
  { later, remindAt, cancelled, unconfirmed }: StallOutlook,
  deps: WorkerTurnStopReportDeps
): boolean {
  const { dispatch, error, since, promised } = stall
  const iso = (ms: number) => new Date(ms).toISOString()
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
        usageLimit: {
          stalledSince: since,
          ...(promised !== undefined ? { promisedAt: promised } : {}),
          ...(later !== undefined ? { continuesAt: later } : {}),
          ...(remindAt !== undefined ? { remindAt } : {}),
          ...(cancelled ? { cancelled } : {}),
          ...(unconfirmed ? { unconfirmed } : {})
        },
        facts: {
          // Keeps a repeat limit quiet: the coordinator now knows Orca could not continue it.
          failureKind: 'usageLimitReached',
          error,
          stalledSince: iso(since),
          ...(later !== undefined ? { continuesAt: iso(later) } : {}),
          ...(remindAt !== undefined ? { remindAt: iso(remindAt) } : {}),
          ...(cancelled ? { continueCancelled: true } : {})
        }
      }
    },
    stallReportId(dispatch.id, stall.report),
    deps
  )
}
