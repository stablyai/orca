import type { OrchestrationDb } from '../../db/orchestration-db'
import { parseDispatchUtcMs } from '../../db/messages/dispatch-read-mail'
import { readWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import { readChatWorkerUsageLimit, type ChatWorkerUsageLimit } from './chat-worker-usage-limit-read'
import { presenceReportId, type WorkerTurnStopReportDeps } from './worker-turn-stop-report'
import {
  heldTurn,
  isOpen,
  isoMs,
  parsePayload,
  sendUsageLimitStall,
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
const MAX_PROMISES = 8
/** How soon a startup deferral, or a reminder that could not be stored, is tried again. */
const STARTUP_RECHECK_MS = 60_000
const MAX_SAVE_RETRIES = 6
const PROBE_MS = 60 * 60_000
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
  /** A report was stored: one that promised a continue, sent now or recovered later, arms it. */
  reported: (dispatchId: string, facts: Record<string, unknown> | undefined) => void
  release: (dispatchId: string) => void
  /** A Dispatch row changed (null: many did); a worker no longer open or stopping owes no stall. */
  retire: (dispatchId: string | null) => void
  /** The database closed or was replaced: no deadline outlives it. */
  dispose: () => void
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
    error: typeof payload.error === 'string' ? payload.error : 'Usage limit reached',
    links,
    ...(turn ? { turn } : {})
  }
}

/** One timer per held chat worker, to the deadline its usage-limit escalation set; what is true when
 *  it fires decides. Armed when the escalation goes out and again after a restart. */
export class ChatWorkerUsageLimitStalls implements UsageLimitStallTimers {
  private readonly armed = new Map<string, { report: string; cancel: () => void; owner: symbol }>()

  /** Workers whose reminder could not be stored through every retry: one shared probe per hour
   *  tries the first again, and any stored reminder re-arms them all. */
  private readonly exhausted = new Set<string>()
  private probe: { cancel: () => void } | undefined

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

  reported = (dispatchId: string, facts: Record<string, unknown> | undefined): void => {
    if (facts?.orcaContinues === true) {
      this.arm(dispatchId)
    }
  }

  /** A worker that works again or went away owes no stall; a no-op when nothing is armed. */
  release = (dispatchId: string): void => {
    this.armed.get(dispatchId)?.cancel()
    this.armed.delete(dispatchId)
    this.exhausted.delete(dispatchId)
    this.keepProbing()
  }

  /** While any reminder that gave up is still owed, one probe stays armed; none once all are gone. */
  private keepProbing(): void {
    if (this.exhausted.size > 0) {
      this.probeLater()
    } else {
      this.probe?.cancel()
      this.probe = undefined
    }
  }

  dispose = (): void => {
    for (const id of this.armed.keys()) {
      this.release(id)
    }
    this.exhausted.clear()
    this.probe?.cancel()
    this.probe = undefined
  }

  private probeLater(): void {
    this.probe ??= this.deps.setTimer(() => {
      this.probe = undefined
      this.probeOne()
    }, PROBE_MS)
  }

  /** One save attempt for the first reminder still owed; one that failed again rejoins the set
   *  without a new retry series, and obsolete ones are dropped on the way. */
  private probeOne(): void {
    for (const id of this.exhausted) {
      try {
        const db = this.deps.getDb()
        const stall = db ? readUsageLimitStall(db, id) : null
        this.exhausted.delete(id)
        if (stall) {
          this.schedule(id, stall.report, this.deps.now(), MAX_SAVE_RETRIES)
          return
        }
      } catch (error) {
        console.warn('[orchestration] probing usage-limit stalls failed', error)
        this.probeLater()
        return
      }
    }
  }

  /** Storage works again: every reminder that gave up is owed once more. */
  private recovered(): void {
    const ids = [...this.exhausted]
    this.exhausted.clear()
    this.probe?.cancel()
    this.probe = undefined
    ids.forEach(this.arm)
  }

  /** Told inside the write that changed the row, so it reads once that write is done. Only tracked
   *  workers are read; a change to many rows (a reset) reads each tracked one once. */
  retire = (dispatchId: string | null): void => {
    const tracked = (id: string) => this.armed.has(id) || this.exhausted.has(id)
    if (dispatchId === null ? this.armed.size + this.exhausted.size === 0 : !tracked(dispatchId)) {
      return
    }
    queueMicrotask(() => {
      try {
        const db = this.deps.getDb()
        const ids = dispatchId === null ? [...this.armed.keys(), ...this.exhausted] : [dispatchId]
        for (const id of ids) {
          if (!db || !isOpen(db.getDispatchContextById(id)) || db.isWorkerStopRequested(id)) {
            this.release(id)
          }
        }
      } catch (error) {
        // A database closed meanwhile has no worker left to remind about.
        this.dispose()
        console.warn('[orchestration] retiring usage-limit stalls failed', error)
      }
    })
  }

  /** One timer per worker: a new one replaces, and cancels, the last. Its entry stays while it
   *  fires, so an arm meanwhile coalesces and a release stops what it would do next. */
  private schedule(dispatchId: string, report: string, at: number, failures = 0): void {
    this.armed.get(dispatchId)?.cancel()
    const owner = Symbol(dispatchId)
    const delay = Math.min(MAX_TIMER_MS, Math.max(0, at - this.deps.now()))
    const timer = this.deps.setTimer(() => this.fire(dispatchId, report, failures, owner), delay)
    this.armed.set(dispatchId, { report, cancel: timer.cancel, owner })
  }

  private async fire(
    dispatchId: string,
    report: string,
    failures: number,
    owner: symbol
  ): Promise<void> {
    const owns = () => this.armed.get(dispatchId)?.owner === owner
    // Whatever this attempt did, the others that gave up keep their probe.
    const done = () => {
      if (owns()) {
        this.armed.delete(dispatchId)
      }
      this.keepProbing()
    }
    try {
      const before = owns() ? this.read(dispatchId, report) : null
      if (!before) {
        done()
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
      // The read awaited: the worker may have moved on, or been released, meanwhile.
      const stall = owns() ? this.read(dispatchId, report) : null
      const db = this.deps.getDb()
      if (!stall || !db) {
        done()
        return
      }
      // A repeat limit replaced the held turn meanwhile: its schedule is the one to read.
      if (stall.turn?.turnItemId !== before.turn?.turnItemId) {
        this.schedule(dispatchId, report, now)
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
      // A known later continue gets one more reminder, up to the cap; an unknown one is said as such.
      const remindAt =
        later !== undefined && stall.links < MAX_PROMISES - 1
          ? later + USAGE_LIMIT_STALL_MARGIN_MS
          : undefined
      const unconfirmed =
        current === null || (current.continues && current.continuesAt === undefined)
          ? (true as const)
          : undefined
      const outlook = { later, remindAt, cancelled: current?.cancelled, unconfirmed }
      if (!sendUsageLimitStall(db, stall, outlook, this.deps)) {
        // Not stored (a full disk, a busy database): still owed, so try again, backing off for
        // about an hour in all; after that the next start's sweep owes it again.
        if (failures < MAX_SAVE_RETRIES) {
          this.schedule(dispatchId, report, now + STARTUP_RECHECK_MS * 2 ** failures, failures + 1)
        } else {
          done()
          this.exhausted.add(dispatchId)
          this.probeLater()
        }
        return
      }
      done()
      if (this.exhausted.size > 0) {
        this.recovered()
      }
      // A reminder that set its next reminder is itself a promise: its deadline is armed now.
      if (remindAt !== undefined) {
        this.arm(dispatchId)
      }
    } catch (error) {
      done()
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
