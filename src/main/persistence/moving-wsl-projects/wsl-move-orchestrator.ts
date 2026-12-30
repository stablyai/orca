/**
 * The general migration's orchestrator. Per distro it decides when the move driver runs:
 * on a trigger that already woke the distro (never a background boot), previewing first,
 * deferring while terminals are busy, backing off on transient failures and parking what needs
 * the user. A finished move's distro is checked for being unregistered or replaced. It never moves
 * anything itself; the driver and its journal own every move.
 */
import type { WslMovePreview, WslMoveResult } from '#shared/wsl-move/wsl-move-driver-types'
import type { WslMoveOrchestratorPorts } from './orchestration/wsl-move-orchestrator-ports'
import { runWslMoveOrchestratorStep } from './orchestration/wsl-move-orchestrator-step'
import { wslMoveJournalKey } from '#shared/wsl-move/wsl-move-cutover'
import type {
  WslMoveOrchestratorDeclineCause,
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorTrigger,
  WslMoveOrchestratorUserAction
} from '#shared/wsl-move/wsl-move-orchestrator-types'
import {
  newWslMoveOrchestratorRecord,
  wslMoveHostAnswered
} from './orchestration/wsl-move-orchestrator-transitions'
import {
  classifyWslMoveOutcome,
  wslMoveCheckThrough
} from './orchestration/wsl-move-orchestrator-outcome'
import { withoutWslMoveFailedTries } from './orchestration/wsl-move-orchestrator-failing'
import {
  sameWslMoveOrchestratorRecord,
  wslMoveStepRecordChanged
} from './orchestration/wsl-move-orchestrator-record-compare'
import { turnOnDroppedWslMoveRetake } from './orchestration/wsl-move-orchestrator-retake'
import { adoptWslMoveRecord } from './orchestration/wsl-move-orchestrator-settle'
import {
  WslMoveOrchestratorQueuedWakes,
  type WslMoveOrchestratorWake
} from './orchestration/wsl-move-orchestrator-queued-wakes'
import { readWslMoveUserAction } from './orchestration/wsl-move-orchestrator-user-action'
import { WslMoveOrchestratorTimers } from './orchestration/wsl-move-orchestrator-timers'
import {
  trackWslMoveCommit,
  trackWslMoveSeen,
  withWslMoveUnlistedWorkspaces
} from './orchestration/wsl-move-orchestrator-notice'
import {
  applyWslMoveHostAddedByUser,
  applyWslMoveReleasedByUser,
  applyWslMoveUserAction,
  applyWslMoveMenuMove,
  withWslMoveOwnFailuresOver,
  type WslMoveUsersFinished,
  settleWslMoveOrchestratorRecord
} from './orchestration/wsl-move-orchestrator-external-transitions'
import { WslMoveOrchestratorSidecar } from './orchestration/wsl-move-orchestrator-sidecar'
import { pruneWslMoveOrchestratorRecords } from './orchestration/wsl-move-orchestrator-prune'
import { recheckWslMovedDistros } from './orchestration/wsl-move-orchestrator-r38-recheck'
import { WslMoveProjectOpenedThrottle } from './orchestration/wsl-move-project-opened-throttle'
import { WslMoveOneAtATime } from './orchestration/wsl-move-one-at-a-time'
import { WslMoveEveryDistroCheck } from './orchestration/wsl-move-every-distro-check'

type Take = (record: WslMoveOrchestratorRecord) => WslMoveOrchestratorRecord

export class WslMoveOrchestrator {
  private readonly records = new Map<string, WslMoveOrchestratorRecord>()
  private readonly sidecar: WslMoveOrchestratorSidecar
  /** What started the step each busy distro runs. */
  private readonly busy = new Map<string, WslMoveOrchestratorTrigger>()
  private readonly timers: WslMoveOrchestratorTimers
  private readonly projectOpened = new WslMoveProjectOpenedThrottle()
  /** A wake that arrived while the distro was busy, run once the current step ends. */
  private readonly queued = new WslMoveOrchestratorQueuedWakes()
  private readonly turns: WslMoveOneAtATime
  private readonly cutOffSetUps = new Set<string>()
  private readonly everyDistro: WslMoveEveryDistroCheck
  private readonly toldOverADay = new Set<string>()
  private readonly inFlight = new Set<Promise<void>>()
  private disposed = false

  constructor(private readonly ports: WslMoveOrchestratorPorts) {
    this.sidecar = new WslMoveOrchestratorSidecar(ports)
    this.timers = new WslMoveOrchestratorTimers(ports, (distro) => this.trigger(distro, 'timer'))
    this.turns = new WslMoveOneAtATime(ports.schedule)
    this.everyDistro = new WslMoveEveryDistroCheck(
      ports,
      () => {
        this.retryLoad()
        this.holdListedDistros()
        return this.choicesLoaded
      },
      // A step under way already checks its distro.
      async (distro) => {
        if (!this.busy.has(wslMoveJournalKey(distro))) {
          await this.trigger(distro, 'launch-check')
        }
      }
    )
    this.adopt()
    this.holdListedDistros()
    void this.prune().catch((error: unknown) =>
      console.warn('[wsl-move] Could not prune inactive moves', error)
    )
  }

  /** Merges the sidecar in once it is readable; false while it is not. */
  private adopt(): boolean {
    const adopted = this.sidecar.tryAdopt(this.records, (record) =>
      adoptWslMoveRecord(this.ports, record)
    )
    // Every record, not only the file's: a timer that fired while held must run again.
    for (const [key, record] of adopted ? this.records : []) {
      this.timers.scheduleFor(key, record, this.disposed)
    }
    return adopted
  }

  /** Reads a sidecar the start could not (a sharing violation passes) and saves the merge. */
  private retryLoad(): void {
    if (!this.sidecar.isLoaded && this.adopt()) {
      this.saveAndPublish()
    }
  }

  list(): WslMoveOrchestratorRecord[] {
    return [...this.records.values()]
  }

  /** False while the sidecar is unread or its set-aside distros unlisted: a missing record proves no choice. */
  get choicesLoaded(): boolean {
    return this.sidecar.isLoaded && !this.sidecar.isAwaitingDistroList
  }

  /**
   * Runs the distro's next step for a trigger. A wake that arrives mid-step runs once after it;
   * a timer then is absorbed (the step it would repeat is under way).
   */
  async trigger(
    distro: string,
    trigger: WslMoveOrchestratorTrigger,
    newHost: WslMoveOrchestratorWake['newHost'] = null
  ): Promise<void> {
    const key = wslMoveJournalKey(distro)
    if (this.disposed || (trigger !== 'user' && !this.ports.autoMoveEnabled())) {
      return
    }
    this.retryLoad()
    this.holdListedDistros()
    // An unread sidecar may hold this distro's decline: only the user's own act moves it now.
    if (trigger !== 'user' && this.sidecar.holdsAutomaticSteps(key)) {
      return
    }
    if (this.busy.has(key)) {
      this.queued.add(key, { distro, trigger, newHost })
      if (trigger === 'user') {
        this.turns.giveUp(key)
      }
      return
    }
    if (
      (trigger === 'project-opened' || trigger === 'project-restored') &&
      !this.projectOpened.take(key, trigger, this.ports.now())
    ) {
      return
    }
    if (trigger === 'launch-check') {
      // Always runs; counted, so the window restoring the same project does not repeat it.
      this.projectOpened.take(key, 'project-restored', this.ports.now())
    }
    await this.run(key, { distro, trigger, newHost })
  }

  private async run(key: string, wake: WslMoveOrchestratorWake): Promise<void> {
    const { distro, trigger } = wake
    this.busy.set(key, trigger)
    const running = (async () => {
      try {
        // The user's Retry is their act on this distro: the driver's reads may start it, as a
        // click would. Every other trigger stays under the background gates.
        await (trigger === 'user'
          ? this.ports.runAsUserAct(distro, () => this.step(key, wake))
          : this.step(key, wake))
      } catch (error) {
        // Triggers are fire-and-forget (status events, timers): a throw must not go unhandled.
        console.warn('[wsl-move] Orchestrator step failed:', error)
      } finally {
        this.busy.delete(key)
        // A step that threw before settling its move leaves it pending, never running.
        const stuck = this.records.get(key)
        if (stuck?.state.kind === 'moving') {
          this.commit(key, trigger, settleWslMoveOrchestratorRecord(stuck, this.ports.now()))
        }
        // In `finally`, so a step that throws never strands the wake queued behind it.
        await this.replayQueued(key)
      }
    })()
    this.inFlight.add(running)
    try {
      await running
    } finally {
      this.inFlight.delete(running)
    }
  }

  /** Resolves once no step is running; the IPC never waits on a move, so tests and quit do. */
  async whenIdle(): Promise<void> {
    while (this.inFlight.size > 0) {
      await Promise.allSettled(this.inFlight)
    }
  }

  /** Runs the wake that arrived while the distro was busy, once it no longer is. */
  private async replayQueued(key: string): Promise<void> {
    const queued = this.disposed || this.busy.has(key) ? undefined : this.queued.take(key)
    return queued && this.run(key, queued)
  }

  /** After a set-aside file, parks each installed distro until the user acts; retried per wake. */
  private holdListedDistros(): void {
    const held = this.sidecar.holdListedDistros(this.records, () => !this.disposed)
    if (!held) {
      return
    }
    const listing: Promise<void> = held
      .then(async (listed) => {
        if (!listed) {
          return
        }
        this.saveAndPublish()
        // The constructor's prune ran before these holds existed; unused ones clear this launch.
        await this.prune().catch((error: unknown) =>
          console.warn('[wsl-move] Could not prune inactive moves', error)
        )
      })
      .finally(() => this.inFlight.delete(listing))
    this.inFlight.add(listing)
  }

  /** The user added the distro's host themselves, which takes back a decline. */
  hostAddedByUser(distro: string): void {
    this.retryLoad()
    const key = wslMoveJournalKey(distro)
    const take = (record: WslMoveOrchestratorRecord) =>
      applyWslMoveHostAddedByUser(record, this.ports.now())
    this.sidecar.release(key)
    // Kept even with no record yet, so a decline in a file read later is taken back too.
    this.sidecar.noteWhileUnread(key, take)
    const current = this.records.get(key)
    if (current) {
      this.commit(key, 'user', take(current), undefined, take)
    }
  }

  /** The user removed the distro's host: park it until the user adds the host or presses Retry. */
  async releasedByUser(distro: string, cause: WslMoveOrchestratorDeclineCause): Promise<void> {
    this.choose(distro, (record) => applyWslMoveReleasedByUser(record, this.ports.now(), cause))
    await this.prune()
  }

  /**
   * Drops records of distros with neither a WSL host nor bridge projects left: nothing can wake
   * them, and the status line would describe a distro the user no longer has.
   */
  async prune(): Promise<void> {
    const changed = await pruneWslMoveOrchestratorRecords({
      records: this.records,
      isBusy: (key) => this.busy.has(key),
      isDisposed: () => this.disposed,
      isDistroInUse: (distro, check) => this.ports.isDistroInUse(distro, check),
      drop: (key) => {
        this.records.delete(key)
        this.timers.cancel(key)
      }
    })
    if (changed) {
      this.saveAndPublish()
    }
  }

  async userAction(
    distro: string,
    action: WslMoveOrchestratorUserAction,
    keys: readonly string[] = []
  ): Promise<{ record: WslMoveOrchestratorRecord }> {
    this.retryLoad()
    const key = wslMoveJournalKey(distro)
    const current = this.recordFor(key, distro)
    const isRecorded = this.records.has(key)
    const asked = readWslMoveUserAction(action, current, isRecorded, this.busy.get(key))
    if (asked.ignored) {
      return { record: current }
    }
    const act = (record: WslMoveOrchestratorRecord) =>
      applyWslMoveUserAction(record, action, this.ports.now(), this.ports.appVersion, keys)
    const next = this.commit(key, 'user', act(current), undefined, act)
    trackWslMoveSeen(this.ports, action, current, next)
    if (asked.startsMove) {
      // The reply carries the new state; the move itself reports through status events.
      void this.trigger(distro, 'user', asked.newHost)
    }
    return { record: this.recordFor(key, distro) }
  }

  /** The startup replaced-distro check, from the registry alone: a moved distro replaced while Orca was closed is offered. */
  async recheckMovedDistros(): Promise<void> {
    this.retryLoad()
    await recheckWslMovedDistros({
      ports: this.ports,
      distros: this.ports.movedDistros(),
      mayCheck: (key) =>
        this.choicesLoaded &&
        !this.disposed &&
        !this.busy.has(key) &&
        !this.sidecar.holdsAutomaticSteps(key),
      recordFor: (key, distro) => this.recordFor(key, distro),
      changedUnder: (key, seen) => this.changedUnder(key, seen),
      commit: (key, next) => this.commit(key, 'startup', next)
    })
  }

  /** Automatic moves are on again: a wait whose timer ran out meanwhile gets a new one. */
  resumeWaits(): void {
    this.timers.resume(this.records, this.disposed)
  }

  /** Once at launch, and when automatic moves come on: not only the open project's distro. */
  async checkEveryDistro(): Promise<void> {
    if (!this.disposed) {
      await this.everyDistro.run()
    }
  }

  dispose(): void {
    this.disposed = true
    this.sidecar.cancelRetryNow()
    this.timers.cancelAll()
    this.everyDistro.stop()
    this.turns.giveUpAll()
  }

  private recordFor(key: string, distro: string): WslMoveOrchestratorRecord {
    return (
      this.records.get(key) ??
      newWslMoveOrchestratorRecord(distro, this.ports.appVersion, this.ports.now())
    )
  }

  /**
   * True when the record changed under an await (the user removed the host, or chose Not now):
   * the step's view is stale and must not overwrite the user's choice.
   */
  private changedUnder(key: string, seen: WslMoveOrchestratorRecord): boolean {
    return wslMoveStepRecordChanged(this.records.get(key) ?? seen, seen)
  }

  private step(key: string, wake: WslMoveOrchestratorWake): Promise<void> {
    const { distro, trigger, newHost } = wake
    // Also a wake that resumes the move they asked for.
    if (trigger === 'user' || this.recordFor(key, distro).userAsked) {
      this.turns.takeAtOnce(key)
    }
    // A step that waited for the user to step away checks again on its own timer (see away.ts).
    return runWslMoveOrchestratorStep(
      {
        ports: this.queued.withoutOwnConnects(this.ports),
        record: this.recordFor(key, distro),
        newHost,
        cutOffSetUps: this.cutOffSetUps,
        ownTurn: () => this.turns.take(key),
        awayRecheck: trigger === 'timer' && this.timers.takeAwayRecheck(key),
        changedUnder: (seen) => this.changedUnder(key, seen),
        current: () => this.records.get(key),
        commit: (next, cause, retakeSettled) =>
          this.commit(key, trigger, next, cause, () => next, retakeSettled)
      },
      distro,
      trigger
    )
      .finally(() => this.turns.release(key))
      .then((end) => this.timers.afterStep(key, this.recordFor(key, distro), end, this.disposed))
  }

  /** The user's own move from a project's menu ended: a parked choice no longer hides the replaced-distro check. */
  userMoveEnded(distro: string, result: WslMoveUsersFinished | 'distro-replaced'): void {
    this.choose(distro, (record) => {
      const now = this.ports.now()
      return result === 'distro-replaced'
        ? applyWslMoveMenuMove(record, now, result)
        : withWslMoveOwnFailuresOver(applyWslMoveMenuMove(record, now), result, now)
    })
  }

  /** After any move, the user's own too: the notice names them until dismissed. */
  noteUnlistedWorkspaces(distro: string, names: readonly string[]): void {
    if (this.disposed) {
      return
    }
    this.retryLoad()
    const key = wslMoveJournalKey(distro)
    const take: Take = (record) => withWslMoveUnlistedWorkspaces(record, names)
    this.commit(key, 'timer', take(this.recordFor(key, distro)), undefined, take)
  }

  /** The move dialog's check of everything left; a running step counts for itself, and a changed record drops its result. */
  userPreviewed(distro: string, preview: WslMovePreview): void {
    const key = wslMoveJournalKey(distro)
    const record = this.records.get(key)
    const outcome = classifyWslMoveOutcome(preview)
    const answered = preview.outcome === 'ready' || wslMoveHostAnswered(outcome)
    if (record && answered && !this.busy.has(key)) {
      // With nothing new there is nothing left that a move could take.
      const through = outcome.next === 'idle' ? 'move' : wslMoveCheckThrough(preview)
      this.commit(key, 'timer', withoutWslMoveFailedTries(record, this.ports.now(), through))
    }
  }

  /** Stores the user's choice, also over a sidecar read later. */
  private choose(distro: string, take: Take): void {
    this.retryLoad()
    const key = wslMoveJournalKey(distro)
    this.commit(key, 'user', take(this.recordFor(key, distro)), undefined, take)
  }

  /** Stores, reports and schedules a record; `replay` re-applies it to a sidecar read later. */
  private commit(
    key: string,
    trigger: WslMoveOrchestratorTrigger,
    next: WslMoveOrchestratorRecord,
    cause?: WslMovePreview | WslMoveResult,
    replay: Take = () => next,
    retakeSettled = false
  ): WslMoveOrchestratorRecord {
    const previous = this.records.get(key)
    if (previous === next || sameWslMoveOrchestratorRecord(previous, next)) {
      return previous ?? next
    }
    if (!retakeSettled) {
      turnOnDroppedWslMoveRetake(this.ports, previous, next)
    }
    this.records.set(key, next)
    this.queued.recordStored(key, next)
    this.sidecar.noteWhileUnread(key, replay)
    if (trigger === 'user') {
      this.sidecar.release(key)
    }
    // Saved first: a telemetry throw must never leave the sidecar behind memory.
    this.saveAndPublish()
    this.timers.scheduleFor(key, next, this.disposed)
    trackWslMoveCommit(this.ports, trigger, previous, next, cause, this.toldOverADay)
    return next
  }

  private saveAndPublish(): void {
    this.sidecar.save(this.records)
    this.ports.publish(this.list(), this.choicesLoaded)
  }
}
