import type { OrchestrationDb } from '../../db/orchestration-db'
import { listUndecidedWorkerRests } from '../../db/worker-presence/worker-presence-store'
import { recordedBackgroundWait } from './chat-worker-background-fallback'
import type { BackgroundWaitCustody } from './restart-worker-stop-report'
import { QUIET_WAIT_REPORT_COVERS_MS } from './worker-quiet-wait-notice'

// Bounds the wait for the restart sweep, should it never report back.
const STARTUP_CUSTODY_MAX_MS = 10 * 60_000
// A recorded wait the sweep could not arm is tried again this often.
const REARM_RETRY_MS = 5 * 60_000

type Timer = (run: () => void, delayMs: number) => { cancel: () => void }

/** Until the restart sweep has armed every recorded wait (`settled`), no quiet-wait notice goes
 *  out: one for a chat a person decides is left to them first. A sweep that stops partway
 *  (`stopped`) frees only the waits whose offer state it marked (`mark`). Past the bound every
 *  notice is free: a worker silent that long should reach its coordinator, even in the one case it
 *  may be a chat a person is deciding. The bound is 10 minutes after the start first waits on the
 *  sweep (`began`); before that, 10 minutes after this process built it, for a process whose sweep
 *  never begins.
 *
 *  A wait the sweep did not arm has no timer, so this arms it from its stored rest: after a sweep
 *  that stopped or failed to arm it, or at the 10-minute bound for a sweep that never reports back.
 *  An arm that fails is tried again in 5 minutes, or by 30 minutes after its turn end if sooner.
 *  Until the sweep settles, which chats this start continues is not settled either, so what this
 *  arms then is the coordinator's notice only (`armNotice`): a worker's wake waits for the sweep. */
export class QuietWaitCustody implements BackgroundWaitCustody {
  private settledAt: number | null = null
  private sweepStopped = false
  private deadline = Date.now() + STARTUP_CUSTODY_MAX_MS
  private begun = false
  private readonly known = new Set<string>()
  /** The waits the sweep set out to arm, once it marked them. */
  private marked: ReadonlySet<string> | null = null
  /** Waits armed in this process, by the sweep or here: each is armed once. */
  private readonly armed = new Set<string>()
  /** Waits whose notice alone was armed before the sweep settled: each once, until armed whole. */
  private readonly noticed = new Set<string>()
  private deadlineTimer: { cancel: () => void } | null = null
  private retry: { cancel: () => void } | null = null
  private resuming: (dispatchId: string) => boolean = () => false

  constructor(
    private readonly deps: {
      getDb: () => OrchestrationDb | null
      setTimer: Timer
      /** Arms a recorded wait's notice from its stored rest (`WorkerBackgroundWaits.arm`). */
      armWait: (db: OrchestrationDb, dispatchId: string) => void
      /** Arms only its coordinator's notice, no wake of its worker (`WorkerBackgroundWaits.armNotice`). */
      armNotice: (db: OrchestrationDb, dispatchId: string) => void
      /** The restart left this chat's cut to a person: no notice speaks for its wait. */
      leaveToPerson: (dispatchId: string, since: number) => void
      /** Notices held for custody that `free` now lets go are looked at again at once. */
      release: (free: (dispatchIds: Iterable<string>) => boolean) => void
    }
  ) {}

  readonly began = (resuming: (dispatchId: string) => boolean): void => {
    this.resuming = resuming
    // The bound runs from the first wait on the sweep, however long restoration took before it.
    if (!this.begun) {
      this.begun = true
      this.deadline = Date.now() + STARTUP_CUSTODY_MAX_MS
    }
    if (this.deadlineTimer || this.settledAt !== null) {
      return
    }
    // A sweep that never reports back arms the waits by the bound.
    this.deadlineTimer = this.deps.setTimer(
      () => {
        if (this.settledAt === null) {
          this.rearm()
        }
      },
      Math.max(0, this.deadline - Date.now())
    )
  }

  /** Arms a recorded wait across a restart, once per process. */
  readonly arm = (db: OrchestrationDb, dispatchId: string): void => {
    if (this.armed.has(dispatchId)) {
      return
    }
    this.deps.armWait(db, dispatchId)
    this.armed.add(dispatchId)
  }

  readonly mark = (db: OrchestrationDb, personDecides: ReadonlyMap<string, boolean>): void => {
    for (const [dispatchId, decides] of personDecides) {
      const recorded = decides ? recordedBackgroundWait(db, dispatchId) : null
      if (recorded) {
        this.deps.leaveToPerson(dispatchId, recorded.since)
      }
    }
    // Known only once every mark is in: a mark that throws leaves them all to the bound.
    for (const dispatchId of personDecides.keys()) {
      this.known.add(dispatchId)
    }
    this.marked = new Set(personDecides.keys())
  }

  readonly settled = (): void => {
    this.settledAt ??= Date.now()
    this.deadlineTimer?.cancel()
    this.deps.release(() => true)
    // A wait whose arm failed is armed here; one the sweep never set out to arm is not its to arm.
    if (this.marked) {
      this.rearm()
    }
  }

  readonly stopped = (): void => {
    this.sweepStopped = true
    // The re-arm below takes over from the bound's timer; the bound still gates release.
    this.deadlineTimer?.cancel()
    this.deps.release((dispatchIds) => this.knownAll(dispatchIds))
    this.rearm()
  }

  /** How long notices for these Dispatches still wait on the sweep; 0 when they may go out. */
  waitFor(dispatchIds: Iterable<string>): number {
    return this.settledAt !== null || this.knownAll(dispatchIds)
      ? 0
      : Math.max(0, this.deadline - Date.now())
  }

  private knownAll(dispatchIds: Iterable<string>): boolean {
    return this.sweepStopped && [...dispatchIds].every((dispatchId) => this.known.has(dispatchId))
  }

  /** Arms each recorded wait the sweep set out to arm (every undecided rest it does not leave to
   *  the restart resume, when it stopped before marking them) and did not: whole once the sweep
   *  settled, its notice only before. */
  private rearm(): void {
    this.retry?.cancel()
    this.retry = null
    const db = this.deps.getDb()
    if (!db) {
      // Orca is closing: the stored rests outlive this process, and the next one arms them.
      return
    }
    const whole = this.settledAt !== null
    let retryIn = REARM_RETRY_MS
    let failed = false
    try {
      for (const dispatchId of this.marked ?? listUndecidedWorkerRests(db)) {
        if (
          this.armed.has(dispatchId) ||
          (!whole && this.noticed.has(dispatchId)) ||
          this.resuming(dispatchId)
        ) {
          continue
        }
        let since: number | undefined
        try {
          since = recordedBackgroundWait(db, dispatchId)?.since
          if (since !== undefined && whole) {
            this.arm(db, dispatchId)
          } else if (since !== undefined) {
            this.deps.armNotice(db, dispatchId)
            this.noticed.add(dispatchId)
          }
        } catch (error) {
          console.warn('[orchestration] arming a quiet-wait notice failed', dispatchId, error)
          failed = true
          const latest = since === undefined ? 0 : since + QUIET_WAIT_REPORT_COVERS_MS - Date.now()
          retryIn = latest > 0 ? Math.min(retryIn, latest) : retryIn
        }
      }
    } catch (error) {
      console.warn('[orchestration] listing waits to arm failed', error)
      failed = true
    }
    if (failed) {
      this.retry = this.deps.setTimer(() => this.rearm(), retryIn)
    }
  }
}
