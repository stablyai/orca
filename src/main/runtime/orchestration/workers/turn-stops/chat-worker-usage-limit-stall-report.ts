import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow } from '../../db/orchestration-records'
import type { ChatWorkerUsageLimit } from './chat-worker-usage-limit-read'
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
  passive: boolean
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
  ended?: 'disabled' | 'failed'
}

/** The stall report for its promise; its stable id makes a resend, after a restart too, a no-op. */
export function sendUsageLimitStall(
  db: OrchestrationDb,
  stall: UsageLimitStall,
  { later, remindAt, cancelled, unconfirmed, ended }: StallOutlook,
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
          ...(unconfirmed ? { unconfirmed } : {}),
          ...(ended ? { ended } : {})
        },
        facts: {
          // Keeps a repeat limit quiet: the coordinator now knows Orca could not continue it.
          failureKind: 'usageLimitReached',
          error,
          stalledSince: iso(since),
          ...(later !== undefined ? { continuesAt: iso(later) } : {}),
          ...(remindAt !== undefined ? { remindAt: iso(remindAt) } : {}),
          ...(cancelled ? { continueCancelled: true } : {}),
          ...(ended ? { continueEnded: ended } : {})
        }
      }
    },
    stallReportId(dispatch.id, stall.report),
    deps
  )
}

export const isoMs = (value: unknown): number | undefined => {
  const ms = typeof value === 'string' ? Date.parse(value) : Number.NaN
  return Number.isFinite(ms) ? ms : undefined
}
export function parsePayload(value: string | null): Record<string, unknown> | null {
  try {
    const parsed: unknown = value ? JSON.parse(value) : null
    return parsed && typeof parsed === 'object' ? { ...parsed } : null
  } catch {
    return null
  }
}
export const isOpen = (dispatch: DispatchContextRow | undefined): dispatch is DispatchContextRow =>
  dispatch?.status === 'pending' || dispatch?.status === 'dispatched'
/** `request:<session>:turn:<item>`, the fence a chat's failed turn rests on. */
export function heldTurn(fence: string): UsageLimitStall['turn'] {
  const match = /^request:(.+?):turn:(.+)$/.exec(fence)
  return match ? { sessionId: match[1], turnItemId: match[2] } : undefined
}

/** A continue Orca still has scheduled for the turn the worker is held on now. */
export function laterContinue(
  current: ChatWorkerUsageLimit | null,
  now: number
): number | undefined {
  const at = current?.continues ? current.continuesAt : undefined
  return at !== undefined && at > now ? at : undefined
}
