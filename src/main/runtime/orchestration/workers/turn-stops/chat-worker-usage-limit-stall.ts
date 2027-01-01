import { AWAKE_CLOCK_SLEEP_GAP_MS } from '../../../../power/awake-clock'
import { readChatWorkerUsageLimit } from './chat-worker-usage-limit-read'
import { openDispatchIds } from './restart-worker-stop-report'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'
import {
  isOpen,
  laterContinue,
  sendUsageLimitStall,
  type UsageLimitStall
} from './chat-worker-usage-limit-stall-report'
import {
  MAX_PROMISES,
  readUsageLimitStall,
  USAGE_LIMIT_STALL_MARGIN_MS,
  USAGE_LIMIT_STALL_STARTUP_DEFER_MS,
  USAGE_LIMIT_STALL_STARTUP_GRACE_MS
} from './chat-worker-usage-limit-stall-read'

export {
  readUsageLimitStall,
  USAGE_LIMIT_STALL_MARGIN_MS,
  USAGE_LIMIT_STALL_STARTUP_DEFER_MS,
  USAGE_LIMIT_STALL_STARTUP_GRACE_MS,
  USAGE_LIMIT_UNKNOWN_RESET_STALL_MS
} from './chat-worker-usage-limit-stall-read'

/** How soon a startup deferral, or a reminder that could not be stored, is tried again. */
const STARTUP_RECHECK_MS = 60_000
const MAX_SAVE_RETRIES = 6
const PROBE_MS = 60 * 60_000
// setTimeout's ceiling; a later deadline re-arms when it fires.
const MAX_TIMER_MS = 2 ** 31 - 1

type Timer = (run: () => unknown, delayMs: number) => { cancel: () => void }

type UsageLimitStallDeps = WorkerTurnStopReportDeps & {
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
  /** The open Dispatches could not be listed: the hourly probe lists and arms them again. */
  rescanLater: () => void
  /** The database closed or was replaced: no deadline outlives it. */
  dispose: () => void
}

/** One timer per held chat worker, to the deadline its usage-limit escalation set; what is true when
 *  it fires decides. Armed when the escalation goes out and again after a restart. */
export class ChatWorkerUsageLimitStalls implements UsageLimitStallTimers {
  private readonly armed = new Map<string, { report: string; cancel: () => void; owner: symbol }>()

  /** Workers whose reminder could not be stored through every retry: one shared probe per hour
   *  tries the first again, and any stored reminder re-arms them all. */
  private readonly exhausted = new Map<string, string | undefined>()
  private probe: { cancel: () => void } | undefined
  private rescan = false
  /** When this process started, or went on after the computer slept through a deadline. */
  private runningSince: number

  constructor(private readonly deps: UsageLimitStallDeps) {
    this.runningSince = deps.startedAt
  }

  /** Timers still armed, for tests that check departed workers leave none behind. */
  get size(): number {
    return this.armed.size
  }

  arm = (dispatchId: string): void => {
    try {
      const db = this.deps.getDb()
      const stall = db ? readUsageLimitStall(db, dispatchId) : null
      // Armed already, or gave up on this same promise: only a save that works retries it.
      const held = this.armed.get(dispatchId)?.report ?? this.exhausted.get(dispatchId)
      if (stall && held === stall.report) {
        return
      }
      this.release(dispatchId)
      if (stall) {
        this.schedule(
          dispatchId,
          stall.report,
          Math.max(stall.due, this.runningSince + USAGE_LIMIT_STALL_STARTUP_GRACE_MS)
        )
      }
    } catch (error) {
      console.warn('[orchestration] arming a usage-limit stall failed', dispatchId, error)
      this.exhausted.set(dispatchId, this.exhausted.get(dispatchId))
      this.probeLater()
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
  rescanLater = (): void => {
    this.rescan = true
    this.probeLater()
  }

  private keepProbing(): void {
    if (this.exhausted.size > 0 || this.rescan) {
      this.probeLater()
    } else {
      this.probe?.cancel()
      this.probe = undefined
    }
  }

  dispose = (): void => {
    this.rescan = false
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
    if (this.rescan) {
      try {
        const db = this.deps.getDb()
        const ids = db ? openDispatchIds(db) : []
        this.rescan = false
        ids.forEach(this.arm)
      } catch (error) {
        console.warn('[orchestration] listing usage-limit stalls failed', error)
        this.probeLater()
        return
      }
    }
    for (const id of this.exhausted.keys()) {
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
    const ids = [...this.exhausted.keys()]
    this.exhausted.clear()
    this.probe?.cancel()
    this.probe = undefined
    ids.forEach(this.arm)
    this.keepProbing()
  }

  /** Told inside the write that changed the row, so it reads once that write is done. Only tracked
   *  workers are read; a change to many rows (a reset) reads each tracked one once. */
  retire = (dispatchId: string | null): void => {
    const tracked = (id: string) => this.armed.has(id) || this.exhausted.has(id)
    if (dispatchId === null ? this.armed.size + this.exhausted.size === 0 : !tracked(dispatchId)) {
      return
    }
    queueMicrotask(() => {
      const db = this.deps.getDb()
      const ids =
        dispatchId === null ? [...this.armed.keys(), ...this.exhausted.keys()] : [dispatchId]
      for (const id of ids) {
        try {
          if (
            !db ||
            !isOpen(db.dispatches.getDispatchContextById(id)) ||
            db.workerStops.isWorkerStopRequested(id)
          ) {
            this.release(id)
          }
        } catch (error) {
          // Unreadable is not obsolete: its timer, or the hourly probe, reads it again.
          console.warn('[orchestration] retiring a usage-limit stall failed', id, error)
        }
      }
    })
  }

  /** One timer per worker: a new one replaces, and cancels, the last. Its entry stays while it
   *  fires, so an arm meanwhile coalesces and a release stops what it would do next. */
  private schedule(dispatchId: string, report: string, at: number, failures = 0): void {
    this.armed.get(dispatchId)?.cancel()
    const owner = Symbol(dispatchId)
    const armedAt = this.deps.now()
    const delay = Math.min(MAX_TIMER_MS, Math.max(0, at - armedAt))
    const timer = this.deps.setTimer(() => {
      const now = this.deps.now()
      // This late, the computer slept through it: as after a start, Orca's sweep goes first.
      if (now - armedAt - delay > AWAKE_CLOCK_SLEEP_GAP_MS) {
        this.runningSince = now
        return this.schedule(dispatchId, report, now + USAGE_LIMIT_STALL_STARTUP_GRACE_MS, failures)
      }
      return this.fire(dispatchId, report, failures, owner)
    }, delay)
    this.armed.set(dispatchId, { report, cancel: timer.cancel, owner })
  }

  private async fire(
    dispatchId: string,
    report: string,
    failures: number,
    owner: symbol
  ): Promise<void> {
    const owns = () => this.armed.get(dispatchId)?.owner === owner
    const done = () => {
      if (owns()) {
        this.armed.delete(dispatchId)
      }
    }
    // Still owed (a full disk, a locked database): back off for about an hour, then the hourly probe.
    const retryLater = () => {
      if (!owns()) {
        done()
      } else if (failures < MAX_SAVE_RETRIES) {
        this.schedule(dispatchId, report, this.deps.now() + 60_000 * 2 ** failures, failures + 1)
      } else {
        done()
        this.exhausted.set(dispatchId, report)
        this.probeLater()
      }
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
      // Just started or woken, Orca's sweep may not have reached a continue that is due: let it.
      if (
        current?.continues &&
        later === undefined &&
        now < this.runningSince + USAGE_LIMIT_STALL_STARTUP_DEFER_MS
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
        retryLater()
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
      console.warn('[orchestration] reporting a usage-limit stall failed', dispatchId, error)
      retryLater()
    } finally {
      // However this attempt ended, the others still owed keep their probe.
      this.keepProbing()
    }
  }

  private read(dispatchId: string, report: string): UsageLimitStall | null {
    const db = this.deps.getDb()
    const stall = db ? readUsageLimitStall(db, dispatchId) : null
    return stall?.report === report ? stall : null
  }
}
