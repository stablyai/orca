import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow } from '../../db/orchestration-records'
import { parseDispatchUtcMs } from '../../db/messages/dispatch-read-mail'
import { readWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import { readChatWorkerUsageLimit, type ChatWorkerUsageLimit } from './chat-worker-usage-limit-read'
import {
  presenceReportId,
  sendWorkerReport,
  stopReportId,
  type WorkerTurnStopReportDeps
} from './worker-turn-stop-report'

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
 *  limit (USAGE_LIMIT_CONTINUE_CHAIN_LIMIT), so this only guards a malformed chain. */
const MAX_PROMISES = 8
/** How soon a startup deferral, or a reminder that could not be stored, is tried again. */
const STARTUP_RECHECK_MS = 60_000
// setTimeout's ceiling; a later deadline re-arms when it fires.
const MAX_TIMER_MS = 2 ** 31 - 1

type Timer = (run: () => unknown, delayMs: number) => { cancel: () => void }

export type UsageLimitStallDeps = WorkerTurnStopReportDeps & {
  setTimer: Timer
  now: () => number
  /** When this process started: a deadline that passed while Orca was down waits out the grace. */
  startedAt: number
}

/** Arms a held worker's deadline, or releases it once the worker resumed or went away. */
export type UsageLimitStallTimers = {
  arm: (dispatchId: string) => void
  release: (dispatchId: string) => void
  /** A Dispatch row changed (null: many did); a worker no longer open or stopping owes no stall. */
  retire: (dispatchId: string | null) => void
  /** The database closed or was replaced: no deadline outlives it. */
  dispose: () => void
}

type UsageLimitStall = {
  dispatch: DispatchContextRow
  from: string
  /** The escalation that promised the continue: one stall report per escalation. */
  report: string
  since: number
  promised?: number
  due: number
  error: string
  /** The turn the worker is held on now, which a quiet repeat limit may have replaced. */
  turn?: { sessionId: string; turnItemId: string }
}

const isoMs = (value: unknown): number | undefined => {
  const ms = typeof value === 'string' ? Date.parse(value) : Number.NaN
  return Number.isFinite(ms) ? ms : undefined
}

function parsePayload(value: string | null): Record<string, unknown> | null {
  try {
    const parsed: unknown = value ? JSON.parse(value) : null
    return parsed && typeof parsed === 'object' ? { ...parsed } : null
  } catch {
    return null
  }
}

const isOpen = (dispatch: DispatchContextRow | undefined): dispatch is DispatchContextRow =>
  dispatch?.status === 'pending' || dispatch?.status === 'dispatched'

/** `request:<session>:turn:<item>`, the fence a chat's failed turn rests on. */
function heldTurn(fence: string): UsageLimitStall['turn'] {
  const match = /^request:(.+?):turn:(.+)$/.exec(fence)
  return match ? { sessionId: match[1], turnItemId: match[2] } : undefined
}

const stallReportId = (dispatchId: string, report: string) =>
  stopReportId(dispatchId, `usage-limit-stall:${report}`)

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
  for (let link = 0; ; link += 1) {
    const reminder = db.getMessageById(stallReportId(dispatchId, promise))
    if (!reminder) {
      break
    }
    const next = parsePayload(reminder.payload)
    const remindAt = isoMs(next?.remindAt)
    if (remindAt === undefined || link >= MAX_PROMISES) {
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
    error: typeof payload.error === 'string' ? payload.error : 'Usage limit reached',
    ...(turn ? { turn } : {})
  }
}

/** What Orca's continue scheduler says now, as the reminder tells it. */
export type StallOutlook = {
  /** A later continue Orca scheduled meanwhile, so the coordinator can choose to wait for it. */
  later: number | undefined
  /** Orca still plans a continue: when the next reminder is due if it never comes. */
  remindAt: number | undefined
  /** A person cancelled the automatic continue. */
  cancelled: true | undefined
}

/** The stall report for its promise; its stable id makes a resend, after a restart too, a no-op. */
export function sendUsageLimitStall(
  db: OrchestrationDb,
  stall: UsageLimitStall,
  { later, remindAt, cancelled }: StallOutlook,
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
          ...(cancelled ? { cancelled } : {})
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

/** One timer per held chat worker, to the deadline its usage-limit escalation set; what is true when
 *  it fires decides. Armed when the escalation goes out and again after a restart. */
export class ChatWorkerUsageLimitStalls implements UsageLimitStallTimers {
  private readonly armed = new Map<string, { report: string; cancel: () => void }>()

  constructor(private readonly deps: UsageLimitStallDeps) {}

  /** Timers still armed, for tests that check departed workers leave none behind. */
  get size(): number {
    return this.armed.size
  }

  arm = (dispatchId: string): void => {
    try {
      const db = this.deps.getDb()
      if (!db) {
        return
      }
      const stall = readUsageLimitStall(db, dispatchId)
      if (this.armed.get(dispatchId)?.report === stall?.report && stall) {
        return
      }
      this.release(dispatchId)
      if (stall) {
        this.schedule(
          dispatchId,
          stall.report,
          Math.max(stall.due, this.deps.startedAt + USAGE_LIMIT_STALL_STARTUP_GRACE_MS)
        )
      }
    } catch (error) {
      console.warn('[orchestration] arming a usage-limit stall failed', dispatchId, error)
    }
  }

  /** A worker that works again or went away owes no stall; a no-op when nothing is armed. */
  release = (dispatchId: string): void => {
    this.armed.get(dispatchId)?.cancel()
    this.armed.delete(dispatchId)
  }

  dispose = (): void => {
    for (const id of this.armed.keys()) {
      this.release(id)
    }
  }

  /** Told inside the write that changed the row, so it reads once that write is done. Only armed
   *  workers are read; a change to many rows (a reset) reads each armed one once. */
  retire = (dispatchId: string | null): void => {
    if (this.armed.size === 0 || (dispatchId !== null && !this.armed.has(dispatchId))) {
      return
    }
    queueMicrotask(() => {
      const db = this.deps.getDb()
      for (const id of dispatchId === null ? [...this.armed.keys()] : [dispatchId]) {
        if (!db || !isOpen(db.getDispatchContextById(id)) || db.isWorkerStopRequested(id)) {
          this.release(id)
        }
      }
    })
  }

  private schedule(dispatchId: string, report: string, at: number): void {
    const delay = Math.min(MAX_TIMER_MS, Math.max(0, at - this.deps.now()))
    const timer = this.deps.setTimer(() => this.fire(dispatchId, report), delay)
    this.armed.set(dispatchId, { report, cancel: timer.cancel })
  }

  private async fire(dispatchId: string, report: string): Promise<void> {
    this.armed.delete(dispatchId)
    try {
      const before = this.read(dispatchId, report)
      if (!before) {
        return
      }
      const now = this.deps.now()
      if (before.due > now) {
        this.schedule(dispatchId, report, before.due)
        return
      }
      const current = before.turn
        ? await readChatWorkerUsageLimit(before.turn.sessionId, before.turn.turnItemId)
        : null
      // The read awaited: the worker may have moved on meanwhile.
      const stall = this.read(dispatchId, report)
      const db = this.deps.getDb()
      if (!stall || !db) {
        return
      }
      const later = laterContinue(current, now)
      // Just started, Orca's sweep may not have reached a continue that is due: let it.
      if (
        current?.continues &&
        later === undefined &&
        now < this.deps.startedAt + USAGE_LIMIT_STALL_STARTUP_DEFER_MS
      ) {
        this.schedule(dispatchId, report, now + STARTUP_RECHECK_MS)
        return
      }
      // A continue Orca still plans at a time it can't read yet (an unloaded chat, an account
      // awaiting room) is checked again later; one whose time passed has failed.
      const remindAt =
        later !== undefined
          ? later + USAGE_LIMIT_STALL_MARGIN_MS
          : current?.continues && current.continuesAt === undefined
            ? now + USAGE_LIMIT_UNKNOWN_RESET_STALL_MS
            : undefined
      const outlook = { later, remindAt, cancelled: current?.cancelled }
      if (!sendUsageLimitStall(db, stall, outlook, this.deps)) {
        // Not stored (a full disk, a busy database): the wake is still owed, so try again.
        this.schedule(dispatchId, report, now + STARTUP_RECHECK_MS)
        return
      }
      // A reminder that set its next reminder is itself a promise: its deadline is armed now.
      if (remindAt !== undefined) {
        this.arm(dispatchId)
      }
    } catch (error) {
      console.warn('[orchestration] reporting a usage-limit stall failed', dispatchId, error)
    }
  }

  private read(dispatchId: string, report: string): UsageLimitStall | null {
    const db = this.deps.getDb()
    const stall = db ? readUsageLimitStall(db, dispatchId) : null
    return stall?.report === report ? stall : null
  }
}

/** A continue Orca still has scheduled for the turn the worker is held on now. */
function laterContinue(current: ChatWorkerUsageLimit | null, now: number): number | undefined {
  const at = current?.continues ? current.continuesAt : undefined
  return at !== undefined && at > now ? at : undefined
}

function unrefTimer(run: () => unknown, delayMs: number): { cancel: () => void } {
  const timer = setTimeout(run, delayMs)
  timer.unref?.()
  return { cancel: () => clearTimeout(timer) }
}

/** This process's stall timers; `deps` is read once, at the first arm. */
export function usageLimitStallTimers(deps: () => WorkerTurnStopReportDeps): UsageLimitStallTimers {
  const startedAt = Date.now()
  let stalls: ChatWorkerUsageLimitStalls | undefined
  const get = () =>
    (stalls ??= new ChatWorkerUsageLimitStalls({
      ...deps(),
      setTimer: unrefTimer,
      now: Date.now,
      startedAt
    }))
  return {
    arm: (dispatchId) => get().arm(dispatchId),
    release: (dispatchId) => stalls?.release(dispatchId),
    retire: (dispatchId) => stalls?.retire(dispatchId),
    dispose: () => stalls?.dispose()
  }
}
