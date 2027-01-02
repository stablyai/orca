// A terminal worker whose terminal a reboot or a terminal daemon crash took keeps its Dispatch, as a cut
// chat worker does. Under "Resume work on restart" its agent resumes once in its own conversation and the
// Dispatch follows it; without it, the resume is offered to a person beside the cut chats. Only a failed
// or dismissed resume reaches the coordinator, as a lost-worker alert.

import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { isEquivalentPaneKey } from '#shared/workspace-layout/stable-pane-id'
import {
  claimLostWorkerRestart,
  claimWorkerRestartResume,
  isWorkerRestartOffered,
  isWorkerRestartResumeOpen,
  openWorkerRestartStage,
  readReplacedWorkerRestartClaim,
  WORKER_RESTART_OFFERED_STAGE,
  WORKER_RESTART_RESUMED_STAGE
} from '../../db/worker-dispatch/worker-restart-resume'
import {
  RESTART_RESUME_REOPEN_WAIT_MS,
  RestartResumeHolds,
  type HeldWorker,
  type PaneRestartOwner
} from './restart-resume-holds'

export {
  RESTART_RESUME_REOPEN_WAIT_MS,
  type TerminalWorkerRestartResumeDeps
} from './restart-resume-holds'

/** How long a pane started again in place has to show its agent before the worker is reported lost. */
export const IN_PLACE_RESTART_RESUME_WAIT_MS = 120_000
/** Held reboot workers reopen once restored terminals are placed, or after this when no window places them. */
const RESTART_RESUME_STARTUP_WAIT_MS = 120_000

export class TerminalWorkerRestartResume extends RestartResumeHolds {
  private startupSettled = false
  private startupDeadline: { cancel: () => void } | null = null

  /** A held worker is resuming; nothing else reports it. */
  isHeld(dispatchId: string): boolean {
    return this.held.has(dispatchId)
  }

  /** Held, resumed by this start, or waiting on a person: the restart stop report has nothing to say. */
  isResumingThisStart(dispatchId: string): boolean {
    return this.held.has(dispatchId) || this.resumed.has(dispatchId) || this.isOffered(dispatchId)
  }

  /** The terminal is gone with the run that ended: the conversation reopens in a new terminal once
   *  startup has settled. False: nothing is held, and the caller handles the lost worker. */
  holdForReopen(
    dispatchId: string,
    fail: () => void,
    options: { lostThisRun?: boolean } = {}
  ): boolean {
    // A pane already starting again in place resumes there; a second terminal would run it twice.
    if (this.held.get(dispatchId)?.inPlace) {
      return true
    }
    // Offered already, maybe before the setting was turned on: only the person's Resume takes it.
    const offered = !this.deps.resumeWorkOnRestart() || this.isOffered(dispatchId)
    if (!(offered ? this.offer(dispatchId) : this.hold(dispatchId, fail))) {
      return false
    }
    if (options.lostThisRun) {
      this.lostThisRun.add(dispatchId)
    }
    if (offered) {
      return true
    }
    if (this.startupSettled) {
      void this.reopen(dispatchId)
    } else {
      // A start whose window never finishes placing terminals must not leave the coordinator waiting.
      this.startupDeadline ??= this.deps.setTimer(
        () => this.settleStartup(),
        RESTART_RESUME_STARTUP_WAIT_MS
      )
    }
    return true
  }

  /** The pane is starting again in place after its process vanished with the daemon or was
   *  replaced with resume; the replacement resumes the conversation there, which
   *  `observePaneAgents` then binds. */
  holdInPlace(
    dispatchId: string,
    paneKey: string,
    lostIncarnation: string | null,
    fail: () => void,
    options: { replaced?: boolean; restart?: HeldWorker['restart']; lostThisRun?: boolean } = {}
  ): boolean {
    if (this.held.has(dispatchId)) {
      return true
    }
    if (options.replaced === true) {
      const claim = readReplacedWorkerRestartClaim(this.deps.getDb(), dispatchId)
      if (!claim) {
        return false
      }
      this.held.set(dispatchId, { claim, fail, replaced: true })
    } else {
      const offered = !this.deps.resumeWorkOnRestart() || this.isOffered(dispatchId)
      if (!this.hold(dispatchId, fail, offered)) {
        return false
      }
    }
    if (options.replaced || options.lostThisRun) {
      this.lostThisRun.add(dispatchId)
    }
    const worker = this.held.get(dispatchId)!
    if (options.restart) {
      worker.restart = options.restart
      worker.settled = options.restart.owner?.settled
    }
    worker.inPlace = { paneKey, lostIncarnation, timer: this.inPlaceExpiry(dispatchId, worker) }
    this.indexInPlaceHold(dispatchId, worker)
    // Its agent may have reported before this hold began.
    this.recheckHeldPane(paneKey)
    return true
  }

  /** The pane's terminal host crashed under a running app. Main starts the pane again, since a window
   *  does so only once the pane is shown. False with the setting off: the caller reports the loss. */
  restartInPlace(
    dispatchId: string,
    paneKey: string,
    lostIncarnation: string | null,
    fail: () => void
  ): boolean {
    if (!this.deps.resumeWorkOnRestart() || this.isOffered(dispatchId)) {
      return false
    }
    // Crashed again before its agent came back: the first start's wait reports it, with no second start.
    if (this.held.has(dispatchId)) {
      return true
    }
    if (!this.holdInPlace(dispatchId, paneKey, lostIncarnation, fail, { lostThisRun: true })) {
      return false
    }
    const worker = this.held.get(dispatchId)
    if (worker) {
      void this.startHeldPane(dispatchId, paneKey, worker)
    }
    return true
  }

  /** Main's restart of a pane stops `lostIncarnation`, the process its worker `dispatchId` runs in:
   *  the worker waits from the stop on for the agent the restart resumes, whichever of that
   *  process's exit and the replacement's bind comes first. Returns the release for a stop that did
   *  not land. */
  holdAcrossPaneRestart(
    dispatchId: string,
    paneKey: string,
    lostIncarnation: string,
    fail: () => void,
    owner?: PaneRestartOwner
  ): (() => void) | null {
    const worker = this.held.get(dispatchId)
    if (worker) {
      return !owner &&
        worker.restart &&
        !worker.restart.owner &&
        worker.inPlace &&
        isEquivalentPaneKey(worker.inPlace.paneKey, paneKey)
        ? this.restartAgain(dispatchId, worker, worker.restart, lostIncarnation, fail)
        : null
    }
    const restart = { stopped: new Set([lostIncarnation]), startPending: true, owner }
    const lostBefore = this.lostThisRun.has(dispatchId)
    return this.holdInPlace(dispatchId, paneKey, lostIncarnation, fail, { replaced: true, restart })
      ? () => {
          if (this.held.get(dispatchId)?.restart === restart) {
            this.forget(dispatchId)
            // The stop never landed, so this restart is no reason an open offer should give.
            if (!lostBefore) {
              this.lostThisRun.delete(dispatchId)
            }
          }
        }
      : null
  }

  /** The exit of a process whose stop already handed its worker to a hold: the hold reports the
   *  worker with this exit's `fail` if its agent never comes back. */
  takeLostProcessExit(processIncarnation: string, fail: () => void): boolean {
    let taken = false
    for (const dispatchId of this.heldByLostProcess.get(processIncarnation) ?? []) {
      const worker = this.held.get(dispatchId)
      if (worker) {
        if (worker.restart?.owner) {
          worker.restart.owner.exited = true
        }
        worker.fail = fail
        taken = true
      }
    }
    return taken
  }

  /** Main's start of a pane a restart stopped resumed `resumedSessionId` (null: none): a worker held
   *  for that restart comes back only in its own conversation, so any other is lost now, not after
   *  the wait. Holds no pending restart start waits on are left alone. */
  releaseReplacedPane(
    paneKey: string,
    resumedSessionId: string | null,
    owner?: PaneRestartOwner
  ): void {
    for (const dispatchId of this.heldForPane(paneKey)?.ids ?? []) {
      const worker = this.held.get(dispatchId)
      if (!worker?.restart?.startPending || worker.restart.owner !== owner) {
        continue
      }
      if (worker.claim.session.providerSession.id === resumedSessionId) {
        worker.restart.startPending = false
      } else {
        this.giveUp(dispatchId)
      }
    }
  }

  /** A person chose Resume on an offered worker: the same once-only resume Resume work on restart runs.
   *  True once its agent is back and owns the Dispatch. */
  async resumeOffered(dispatchId: string, fail: () => void): Promise<boolean> {
    const db = this.deps.getDb()
    const pending = this.held.get(dispatchId)
    // Already resuming from another Resume: that one decides.
    if (!db || (pending && !pending.offered)) {
      return pending?.answer ?? pending !== undefined
    }
    const stage = openWorkerRestartStage(db, dispatchId)
    // Resumed already from another client: that resume stands.
    const claim = stage === WORKER_RESTART_OFFERED_STAGE && claimWorkerRestartResume(db, dispatchId)
    if (!claim) {
      return stage === WORKER_RESTART_RESUMED_STAGE
    }
    if (pending) {
      // Its pane has not shown the agent yet: the answer waits until it does, or it is reported lost.
      delete pending.offered
      pending.answer = new Promise((resolve) => (pending.settled = resolve))
      return pending.answer
    }
    const worker: HeldWorker = { claim, fail }
    this.held.set(dispatchId, worker)
    const dispatch = db.dispatches.getDispatchContextById(dispatchId)
    const paneKey = dispatch?.assignee_pane_key ?? ''
    const handle = paneKey ? this.deps.handleForPane(paneKey) : null
    const authority = handle ? this.deps.terminalAuthority(handle) : null
    const live = authority?.processIncarnation
    const bound = live !== undefined && live === dispatch?.process_incarnation
    // Its pane runs its own conversation, bound or restored late: never a second copy, nor another's.
    const inPane = this.deps.paneConversation(
      authority?.paneKey ?? paneKey,
      claim.session.providerSession.id
    )
    const own = inPane === 'own' || (bound && inPane === 'unknown')
    // A repeat Resume while this one runs shares its answer.
    worker.answer =
      handle && live !== undefined && own
        ? this.bind(dispatchId, worker, handle, { rebind: !bound }).catch(() => {
            this.giveUp(dispatchId)
            return false
          })
        : this.reopen(dispatchId)
    return worker.answer
  }

  /** Startup restoration is done: held terminals reopen now, later ones at once. */
  settleStartup(): void {
    this.startupSettled = true
    this.startupDeadline?.cancel()
    this.startupDeadline = null
    for (const [dispatchId, worker] of this.held) {
      if (!worker.inPlace) {
        void this.reopen(dispatchId)
      }
    }
  }

  /** A pane's process changed: an agent that reported its conversation before then is bound now,
   *  since its hooks report a conversation only when it changes. */
  recheckHeldPanes(): void {
    for (const { paneKey } of this.heldByPaneKey.values()) {
      this.recheckHeldPane(paneKey)
    }
  }

  private recheckHeldPane(paneKey: string): void {
    this.observePaneAgents(
      this.deps.paneSessions(paneKey).map((sessionId) => ({ paneKey, sessionId }))
    )
  }

  /** Panes whose agent reported its conversation; a held pane's new process takes its Dispatch. */
  observePaneAgents(sessions: readonly { paneKey: string; sessionId: string }[]): void {
    // Runs on every hook status change; nearly always nothing waits.
    if (this.heldByPaneKey.size === 0 || sessions.length === 0) {
      return
    }
    for (const { paneKey, sessionId } of sessions) {
      const pane = this.heldForPane(paneKey)
      if (!pane) {
        continue
      }
      for (const dispatchId of pane.ids) {
        const worker = this.held.get(dispatchId)
        const inPlace = worker?.inPlace
        // Only the worker's own conversation in its own pane takes the Dispatch, not another agent there.
        if (!worker || !inPlace || worker.claim.session.providerSession.id !== sessionId) {
          continue
        }
        // A report can precede registration. Recheck the hook row at its current address.
        pane.paneKey = paneKey
        const handle = this.deps.handleForPane(paneKey)
        const authority = handle ? this.deps.terminalAuthority(handle) : null
        if (
          !handle ||
          !authority ||
          authority.processIncarnation === inPlace.lostIncarnation ||
          worker.restart?.stopped.has(authority.processIncarnation)
        ) {
          continue
        }
        const allowed = worker.restart?.owner?.canBind(authority.processIncarnation)
        if (allowed === 'pending') {
          continue
        }
        if (allowed === false) {
          this.giveUp(dispatchId)
          continue
        }
        inPlace.timer.cancel()
        void this.bind(dispatchId, worker, handle).catch(() => this.giveUp(dispatchId))
      }
    }
  }

  /** Restarted again before its agent came back: the hold also covers this stopped process and
   *  waits for this restart's start. The release puts the hold back as it was. */
  private restartAgain(
    dispatchId: string,
    worker: HeldWorker,
    restart: NonNullable<HeldWorker['restart']>,
    stopped: string,
    fail: () => void
  ): () => void {
    const previous = { fail: worker.fail, startPending: restart.startPending }
    restart.stopped.add(stopped)
    this.indexLostProcess(dispatchId, stopped)
    restart.startPending = true
    worker.fail = fail
    if (worker.inPlace) {
      worker.inPlace.timer.cancel()
      worker.inPlace.timer = this.inPlaceExpiry(dispatchId, worker)
    }
    return () => {
      restart.stopped.delete(stopped)
      if (this.held.get(dispatchId) === worker && worker.inPlace?.lostIncarnation !== stopped) {
        this.unindexLostProcess(dispatchId, stopped)
      }
      restart.startPending = previous.startPending
      worker.fail = previous.fail
    }
  }

  /** A pane started again in place has a while to show its agent. An offer outlives a pane that
   *  never shows it: Resume then reopens it in a new terminal. */
  private inPlaceExpiry(dispatchId: string, worker: HeldWorker): { cancel: () => void } {
    const expire = () => (worker.offered ? this.removeHeld(dispatchId) : this.giveUp(dispatchId))
    return this.deps.setTimer(expire, IN_PLACE_RESTART_RESUME_WAIT_MS)
  }

  private async startHeldPane(
    dispatchId: string,
    paneKey: string,
    worker: HeldWorker
  ): Promise<void> {
    const { worktreeId, session } = worker.claim
    const started = await this.inReopenSlot(async () => {
      const db = this.deps.getDb()
      // Back already, stopped or released while it waited for its turn: nothing starts.
      if (
        this.held.get(dispatchId) !== worker ||
        !db ||
        !isWorkerRestartResumeOpen(db, dispatchId)
      ) {
        return false
      }
      const start = this.deps.startPane(worktreeId, paneKey, session).catch((error: unknown) => {
        console.warn('[orchestration] restarting a worker pane after a host crash failed', {
          dispatchId,
          error
        })
        return false
      })
      // A start that never answers must not keep its turn from the other workers.
      return withTimeout(start, RESTART_RESUME_REOPEN_WAIT_MS, false)
    })
    if (!started && this.held.get(dispatchId) === worker) {
      this.giveUp(dispatchId)
    }
  }

  private isOffered(dispatchId: string): boolean {
    const db = this.deps.getDb()
    return db !== null && isWorkerRestartOffered(db, dispatchId)
  }

  /** Resume work on restart is off: the resume waits on a person, durably, and nothing happens meanwhile. */
  private offer(dispatchId: string): boolean {
    // Offered before: still offered, and no news that would bring a closed toast back.
    if (this.isOffered(dispatchId)) {
      return true
    }
    const claim = claimLostWorkerRestart(
      this.deps.getDb(),
      dispatchId,
      WORKER_RESTART_OFFERED_STAGE
    )
    if (claim) {
      this.deps.offersChanged()
    }
    return claim !== null
  }

  private hold(dispatchId: string, fail: () => void, offered = false): boolean {
    if (this.held.has(dispatchId)) {
      return true
    }
    const stage = offered ? WORKER_RESTART_OFFERED_STAGE : WORKER_RESTART_RESUMED_STAGE
    // Offered before: held again without news that would bring a closed toast back.
    const raise = offered && !this.isOffered(dispatchId)
    const claim = claimLostWorkerRestart(this.deps.getDb(), dispatchId, stage)
    if (!claim) {
      return false
    }
    this.held.set(dispatchId, { claim, fail, ...(offered ? { offered: true as const } : {}) })
    if (raise) {
      this.deps.offersChanged()
    }
    return true
  }
}
