import { openDispatchIds } from './restart-worker-stop-report'
import { isOpen, type UsageLimitStall } from './chat-worker-usage-limit-stall-report'
import {
  readUsageLimitStall,
  USAGE_LIMIT_STALL_STARTUP_GRACE_MS
} from './chat-worker-usage-limit-stall-read'
import {
  PassiveUsageLimitDispositionWatch,
  recheckPassiveUsageLimitHold,
  runDueUsageLimitStall,
  type ArmedStall,
  type UsageLimitStallDeps,
  type UsageLimitStallTimers
} from './chat-worker-usage-limit-recheck'

export type { UsageLimitStallDeps, UsageLimitStallTimers } from './chat-worker-usage-limit-recheck'

export {
  readUsageLimitStall,
  USAGE_LIMIT_STALL_MARGIN_MS,
  USAGE_LIMIT_STALL_STARTUP_DEFER_MS,
  USAGE_LIMIT_STALL_STARTUP_GRACE_MS,
  USAGE_LIMIT_UNKNOWN_RESET_STALL_MS
} from './chat-worker-usage-limit-stall-read'

const MAX_SAVE_RETRIES = 6
const PROBE_MS = 60 * 60_000
// setTimeout's ceiling; a later deadline re-arms when it fires.
const MAX_TIMER_MS = 2 ** 31 - 1

/** One timer per held chat worker, to the deadline its usage-limit escalation set; what is true when
 *  it fires decides. Armed when the escalation goes out and again after a restart. */
export class ChatWorkerUsageLimitStalls implements UsageLimitStallTimers {
  private readonly armed = new Map<string, ArmedStall>()
  private readonly exhausted = new Map<string, string | undefined>()
  private probe: { cancel: () => void } | undefined
  private rescan = false
  private readonly dispositionWatch = new PassiveUsageLimitDispositionWatch((id) =>
    this.recheck(id)
  )

  constructor(private readonly deps: UsageLimitStallDeps) {}

  get size(): number {
    return this.armed.size
  }

  arm = (dispatchId: string): void => {
    try {
      const db = this.deps.getDb()
      const stall = db ? readUsageLimitStall(db, dispatchId) : null
      const existing = this.armed.get(dispatchId)
      const held = existing?.report ?? this.exhausted.get(dispatchId)
      if (stall && held === stall.report) {
        if (existing) {
          existing.sessionId = stall.turn?.sessionId
          existing.passive = stall.passive === true
          this.dispositionWatch.sync(this.armed)
        }
        return
      }
      this.release(dispatchId)
      if (stall) {
        const at = Math.max(stall.due, this.deps.startedAt + USAGE_LIMIT_STALL_STARTUP_GRACE_MS)
        this.schedule(dispatchId, stall.report, at, 0, stall)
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
    this.dispositionWatch.sync(this.armed)
    this.keepProbing()
  }

  /** Wakes passive holds immediately when their scheduled automatic continue fails, cancels, or turns off. */
  recheck = (sessionId?: string): void => {
    for (const [dispatchId, entry] of this.armed) {
      if (!entry.passive || (sessionId !== undefined && entry.sessionId !== sessionId)) {
        continue
      }
      if (entry.rechecking) {
        entry.recheckQueued = true
        continue
      }
      void this.recheckOne(dispatchId, entry.report, entry.owner)
    }
  }

  private async recheckOne(dispatchId: string, report: string, owner: symbol): Promise<void> {
    const entry = this.armed.get(dispatchId)
    if (entry?.owner !== owner) {
      return
    }
    entry.rechecking = true
    entry.recheckQueued = false
    try {
      const outcome = await recheckPassiveUsageLimitHold({
        dispatchId,
        readCurrent: () =>
          this.armed.get(dispatchId)?.owner === owner ? this.read(dispatchId, report) : null,
        deps: this.deps
      })
      if (outcome.kind === 'rescan') {
        entry.recheckQueued = true
      } else if (outcome.kind === 'retry-save') {
        this.schedule(dispatchId, report, this.deps.now() + 60_000, 1, outcome.stall)
      } else if (outcome.kind === 'woken') {
        this.release(dispatchId)
        if (this.exhausted.size > 0) {
          this.recovered()
        }
      }
    } catch (error) {
      console.warn('[orchestration] rechecking a passive usage-limit hold failed', dispatchId, error)
    } finally {
      const currentEntry = this.armed.get(dispatchId)
      if (currentEntry?.owner === owner) {
        currentEntry.rechecking = false
        if (currentEntry.recheckQueued) {
          currentEntry.recheckQueued = false
          void this.recheckOne(dispatchId, report, owner)
        }
      }
    }
  }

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
    this.dispositionWatch.dispose()
  }

  private probeLater(): void {
    this.probe ??= this.deps.setTimer(() => {
      this.probe = undefined
      this.probeOne()
    }, PROBE_MS)
  }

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
          this.schedule(id, stall.report, this.deps.now(), MAX_SAVE_RETRIES, stall)
          return
        }
      } catch (error) {
        console.warn('[orchestration] probing usage-limit stalls failed', error)
        this.probeLater()
        return
      }
    }
  }

  private recovered(): void {
    const ids = [...this.exhausted.keys()]
    this.exhausted.clear()
    this.probe?.cancel()
    this.probe = undefined
    ids.forEach(this.arm)
    this.keepProbing()
  }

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
          if (!db || !isOpen(db.getDispatchContextById(id)) || db.isWorkerStopRequested(id)) {
            this.release(id)
          }
        } catch (error) {
          console.warn('[orchestration] retiring a usage-limit stall failed', id, error)
        }
      }
    })
  }

  private schedule(
    dispatchId: string,
    report: string,
    at: number,
    failures = 0,
    stall?: UsageLimitStall
  ): void {
    const previous = this.armed.get(dispatchId)
    previous?.cancel()
    const owner = Symbol(dispatchId)
    const delay = Math.min(MAX_TIMER_MS, Math.max(0, at - this.deps.now()))
    const timer = this.deps.setTimer(() => this.fire(dispatchId, report, failures, owner), delay)
    this.armed.set(dispatchId, {
      report,
      cancel: timer.cancel,
      owner,
      sessionId: stall ? stall.turn?.sessionId : previous?.sessionId,
      passive: stall ? stall.passive === true : (previous?.passive ?? false)
    })
    this.dispositionWatch.sync(this.armed)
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
        this.dispositionWatch.sync(this.armed)
      }
    }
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
      const outcome = await runDueUsageLimitStall({
        dispatchId,
        failures,
        now: this.deps.now(),
        startedAt: this.deps.startedAt,
        readCurrent: () => (owns() ? this.read(dispatchId, report) : null),
        deps: this.deps
      })
      if (outcome.kind === 'done') {
        done()
      } else if (outcome.kind === 'reschedule') {
        this.schedule(dispatchId, report, outcome.at, outcome.failures, outcome.stall)
      } else if (outcome.kind === 'retry-save') {
        retryLater()
      } else {
        done()
        if (this.exhausted.size > 0) {
          this.recovered()
        }
        if (outcome.remindAt !== undefined) {
          this.arm(dispatchId)
        }
      }
    } catch (error) {
      console.warn('[orchestration] reporting a usage-limit stall failed', dispatchId, error)
      retryLater()
    } finally {
      this.keepProbing()
    }
  }

  private read(dispatchId: string, report: string): UsageLimitStall | null {
    const db = this.deps.getDb()
    const stall = db ? readUsageLimitStall(db, dispatchId) : null
    return stall?.report === report ? stall : null
  }
}
