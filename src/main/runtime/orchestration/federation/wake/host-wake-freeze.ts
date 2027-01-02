import { performance } from 'node:perf_hooks'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { isGatewayPausedPty } from '../../db/federation/gateway-pause-store'
import { withDispatchSignalLock } from './dispatch-signal-lock'
import {
  addWakeHold,
  countWakeResumeSend,
  listFreezableDispatches,
  listWakeHolds,
  pruneSettledWakeHolds,
  isWakeHoldWorkActive,
  readWakeHold,
  recordWakeVerdict,
  removeWakeHold,
  type WakeHold
} from '../../db/federation/wake-hold-store'

/** How often the clocks are compared, and the gap between them that means this host was asleep. */
const WAKE_CHECK_MS = 5_000
const WAKE_GAP_MS = 15_000
/** A resume is repeated on this many checks before its hold goes: a daemon acknowledges a signal before
 *  delivering it, and a repeated resume is harmless. */
const RESUME_SENDS = 3
/** How often an unconfirmed stop of a superseded copy is tried again. */
const STOP_RETRY_MS = 30_000

export type WakeAnswerVerdict = 'go' | 'superseded'

export type HostWakeFreezeDeps = {
  db: () => OrchestrationDb | null
  /** The PTY a terminal handle shows now; null when it has none. Read once, when the hold is made. */
  resolvePty: (handle: string) => string | null
  /** Stops (SIGSTOP) or resumes (SIGCONT) every process of one exact PTY. */
  signalPty: (ptyId: string, signal: 'SIGSTOP' | 'SIGCONT') => Promise<void>
  /** Stops a superseded worker and its helpers; true only when the stop is confirmed. */
  stopSuperseded: (dispatchId: string) => Promise<boolean>
  /** Kills every process of one exact PTY, frozen or not; true only once that PTY is proven gone. */
  terminatePty: (ptyId: string) => Promise<boolean>
  now?: () => number
  monotonic?: () => number
}

export type WakeAnswerResult =
  | { status: 'released' | 'kept_frozen' }
  | { status: 'not_held' | 'stale_answer' | 'superseded_already' | 'released_already' }

/** After this host sleeps, the work remote homes coordinate here may have moved elsewhere. On wake it
 *  freezes that work's agents and holds them until each home answers: go releases, superseded keeps
 *  it frozen for the home to stop. No answer keeps it held. */
export class HostWakeFreeze {
  private timer: ReturnType<typeof setTimeout> | null = null
  private lastWall = 0
  private lastMono = 0
  private readonly lastStopAttempt = new Map<string, number>()

  constructor(private readonly deps: HostWakeFreezeDeps) {}

  private wall(): number {
    return this.deps.now?.() ?? Date.now()
  }

  private mono(): number {
    return this.deps.monotonic?.() ?? performance.now()
  }

  start(): void {
    if (this.timer) {
      return
    }
    this.lastWall = this.wall()
    this.lastMono = this.mono()
    this.scheduleCheck()
  }

  private scheduleCheck(): void {
    this.timer = setTimeout(() => {
      void this.check()
        .catch((error: unknown) => {
          console.warn('[orchestration] Wake check failed:', error)
          return []
        })
        .finally(() => {
          if (this.timer) {
            this.scheduleCheck()
          }
        })
    }, WAKE_CHECK_MS)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  /** Wall time runs on through a sleep while this process's own clock does not. A wall-clock step
   *  (NTP, a manual change, a hypervisor pause) also looks like a wake: the home answers go for work it
   *  did not move, so such a freeze lasts one round trip. Processes that left the PTY's process groups
   *  (setsid daemons) are not frozen; Windows is not frozen at all. */
  async check(): Promise<string[]> {
    const wall = this.wall()
    const mono = this.mono()
    const gap = wall - this.lastWall - (mono - this.lastMono)
    this.lastWall = wall
    this.lastMono = mono
    const frozen = gap > WAKE_GAP_MS ? await this.freezeAfterWake(new Date(wall).toISOString()) : []
    // Each kind of recovery runs whatever the other did, and each hold on its own.
    await Promise.allSettled([this.repeatResumes(), this.retryStops(wall)])
    return frozen
  }

  /** Answered go: the resume is sent again on a few checks, then the hold goes. */
  private async repeatResumes(): Promise<void> {
    const db = this.deps.db()
    for (const hold of db ? listWakeHolds(db) : []) {
      if (hold.verdict === 'go') {
        await this.serialized(hold.dispatchId, () => this.sendResume(hold.dispatchId)).catch(
          (error: unknown) =>
            console.warn(`[orchestration] Resuming ${hold.dispatchId} after wake failed:`, error)
        )
      }
    }
  }

  private async sendResume(dispatchId: string): Promise<void> {
    const db = this.deps.db()
    const hold = db ? readWakeHold(db, dispatchId) : null
    if (!db || !hold) {
      return
    }
    // false: its terminal has no live process left, so nothing remains frozen.
    if (hold.verdict !== 'go') {
      return
    }
    // Paused for a lost gateway as well: its own resume continues it once the gateway is back.
    if (!isGatewayPausedPty(db, hold.ptyId)) {
      await this.deps.signalPty(hold.ptyId, 'SIGCONT')
    }
    countWakeResumeSend(db, hold, RESUME_SENDS)
  }

  /** A superseded copy whose stop was not confirmed is stopped again here; nobody else will. */
  private async retryStops(now: number): Promise<void> {
    const db = this.deps.db()
    for (const hold of db ? listWakeHolds(db) : []) {
      const last = this.lastStopAttempt.get(hold.dispatchId) ?? 0
      if (hold.verdict === 'superseded' && now - last >= STOP_RETRY_MS) {
        await this.settleSuperseded(hold.dispatchId).catch(() => false)
      }
    }
  }

  /** Ends a superseded copy: its Dispatch is stopped (unless it settled already), then its exact held
   *  terminal is killed while still frozen. It is never resumed, since a stop that settles only the
   *  Dispatch can leave the terminal's processes alive. Until both are done the hold stays and the
   *  checks try again. */
  settleSuperseded(dispatchId: string): Promise<boolean> {
    return this.serialized(dispatchId, async () => {
      const db = this.deps.db()
      const hold = db ? readWakeHold(db, dispatchId) : null
      if (!db || hold?.verdict !== 'superseded') {
        return false
      }
      this.lastStopAttempt.set(dispatchId, this.wall())
      const active = isWakeHoldWorkActive(db, dispatchId)
      if (active && !(await this.deps.stopSuperseded(dispatchId))) {
        return false
      }
      if (!(await this.deps.terminatePty(hold.ptyId))) {
        return false
      }
      removeWakeHold(db, dispatchId)
      this.lastStopAttempt.delete(dispatchId)
      return true
    })
  }

  private serialized<T>(dispatchId: string, run: () => Promise<T>): Promise<T> {
    return withDispatchSignalLock(dispatchId, run)
  }

  /** Freezes every running remote-owned agent here; returns the dispatches now held. */
  async freezeAfterWake(wokeAt: string): Promise<string[]> {
    const db = this.deps.db()
    if (!db) {
      return []
    }
    // Windows has no process stop: no hold is claimed that nothing enforces; the zombie rule remains.
    if (process.platform === 'win32') {
      return []
    }
    const frozen: string[] = []
    for (const work of listFreezableDispatches(db)) {
      const ptyId = this.deps.resolvePty(work.terminalHandle)
      if (!ptyId) {
        // No live process to freeze; the zombie rule covers it if it comes back.
        continue
      }
      // In the hold's queue, so no answer or resume for its previous hold interleaves with this freeze.
      await this.serialized(work.dispatchId, async () => {
        addWakeHold(db, { ...work, ptyId, wokeAt })
        // An earlier unanswered or superseded hold stays as it was: freeze only the PTY it records, so
        // no frozen process is left without a hold that can release or end it.
        const held = readWakeHold(db, work.dispatchId)
        if (!held) {
          return
        }
        try {
          await this.deps.signalPty(held.ptyId, 'SIGSTOP')
        } catch (error) {
          console.warn(`[orchestration] Freezing ${work.dispatchId} after wake failed:`, error)
        }
      })
      frozen.push(work.dispatchId)
    }
    if (frozen.length > 0) {
      console.warn(
        `[orchestration] Woke from sleep; holding ${frozen.length} worker(s) for their homes.`
      )
    }
    return frozen
  }

  holds(): WakeHold[] {
    const db = this.deps.db()
    if (!db) {
      return []
    }
    pruneSettledWakeHolds(db)
    return listWakeHolds(db)
  }

  /** A home's answer for one held dispatch. Refused when older than one applied, for an earlier hold
   *  (wokeAt), or a go after superseded; the same answer repeated retries an attempt that failed. */
  answer(
    dispatchId: string,
    generation: number,
    verdict: WakeAnswerVerdict,
    wokeAt: string
  ): Promise<WakeAnswerResult> {
    return this.serialized(dispatchId, async () => {
      const db = this.deps.db()
      const hold = db ? readWakeHold(db, dispatchId) : null
      if (!db || !hold) {
        return { status: 'not_held' }
      }
      // Bound to one hold: an answer for an earlier wake never acts on a re-armed one.
      const stale =
        (hold.lastGeneration !== null && generation < hold.lastGeneration) || wokeAt !== hold.wokeAt
      if (stale) {
        return { status: 'stale_answer' }
      }
      if (!recordWakeVerdict(db, hold, verdict, generation)) {
        return { status: hold.verdict === 'go' ? 'released_already' : 'superseded_already' }
      }
      if (verdict === 'superseded') {
        // Frozen, or released and moved since: the caller stops it, and releases only once that is confirmed.
        return { status: 'kept_frozen' }
      }
      await this.sendResume(dispatchId)
      return { status: 'released' }
    })
  }
}
