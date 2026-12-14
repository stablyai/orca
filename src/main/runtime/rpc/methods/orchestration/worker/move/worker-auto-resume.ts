import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { readServerLease } from '../../../../../orchestration/db/federation/federation-lease-store'
import { getRemoteDispatch } from '../../../../../orchestration/db/remote-owned/remote-dispatch-records'
import { getRemoteRunLink } from '../../../../../orchestration/db/remote-owned/remote-run-links'
import { getTaskMoveGeneration } from '../../../../../orchestration/db/session-archive/session-archive-records'
import { callRemoteOwnedServer } from '../../../../../orchestration/federation/remote-owned/remote-owned-calls'
import { errorMessage } from '../../../../../../../shared/errors/error-message'
import { noteWorkerSuperseded } from './worker-superseded-hooks'
import {
  moveCallerForTask,
  noteResumeRefusal,
  resumeCandidates,
  serverLeaseStates,
  stillLost,
  takeResumeRefusal
} from './resume-candidates'
import { noticeAwayNotReplaced, noticeResumeGaveUp } from './worker-move-notice'
import { replaceWithinDeadline } from './worker-move-stuck-resume'
import { parkedPoolPods } from '../../../../../orchestration/worker-join/pool-manager/parked-pool-pods'
import { isFleetRunDispatch } from '../../../../../../automations/fleet/automation-fleet-dispatches'
import {
  federationLeases,
  readDispatchLeaseEvent,
  readServerAwayEvent,
  readServerWokeEvent,
  type DispatchLeaseEvent,
  type ServerAwayEvent
} from './worker-move-leases'

/** A lost worker is resumed elsewhere at most this many times, each after its backoff. */
export const AUTO_RESUME_BACKOFF_MS = [30_000, 120_000, 480_000] as const
const SUPERSEDE_TIMEOUT_MS = 30_000
// Away for these reasons past this grace, the Run is told to recover its worker; a suspended pool resumes in place.
const AWAY_GRACE_MS: ReadonlyMap<string, number> = new Map([
  ['notice', 0],
  ['laptop_silent', 120_000]
])
// Shown as the caller of a resume nobody typed; the start binds by the Task's Run, not by it.
const AUTO_RESUME_CALLER = 'orca:auto-resume'

type Timer = { cancel: () => void }

/** What a woken worker's host is told: fence it, or let it go on under its hold. */
type WakeCallParams = {
  dispatch: string
  generation: number
  verdict?: 'go' | 'superseded'
  wokeAt?: string
}

export type WorkerAutoResumeDeps = {
  runtime: OrcaRuntimeService
  setTimer: (run: () => void, delayMs: number) => Timer
  /** Where a lost worker may resume, best first; `here` is this coordinator. */
  candidates: (event: DispatchLeaseEvent) => Promise<string[]>
}

/**
 * Resumes workers the lease monitor reports lost (lease lapsed and the host proven gone): each is
 * re-placed from its archive on a live server as a retry of its Task. One that answers again
 * before its resume starts is left alone; one that answers after it was replaced is stopped there.
 */
export class WorkerAutoResume {
  private readonly pending = new Map<string, Timer>()
  /** Tries per lost Dispatch, failed or with nowhere to go; bounded like the backoff. */
  private readonly tries = new Map<string, number>()
  private unsubscribe: (() => void) | null = null

  constructor(private readonly deps: WorkerAutoResumeDeps) {}

  start(): boolean {
    const leases = federationLeases(this.deps.runtime)
    if (!leases || this.unsubscribe) {
      return Boolean(this.unsubscribe)
    }
    // Replay: a coordinator restarted while a worker was lost still resumes it. A runtime closing
    // under it (shutdown, tests) leaves auto-resume off rather than throwing.
    try {
      this.unsubscribe = leases.subscribe((event) => this.observe(event), { replayLost: true })
      console.info('[orchestration] auto-resume watches worker leases')
    } catch (error) {
      console.warn('[orchestration] auto-resume could not subscribe to leases', error)
      return false
    }
    return true
  }

  stop(): void {
    this.unsubscribe?.()
    this.unsubscribe = null
    for (const timer of this.pending.values()) {
      timer.cancel()
    }
    this.pending.clear()
  }

  observe(raw: unknown): void {
    const woke = readServerWokeEvent(raw)
    if (woke) {
      for (const dispatchId of woke.dispatchIds) {
        void this.answerWake(dispatchId, woke.environmentId, woke.wokeAt.get(dispatchId))
      }
      return
    }
    const away = readServerAwayEvent(raw)
    if (away) {
      this.observeAway(away)
      return
    }
    const event = readDispatchLeaseEvent(raw)
    if (!event) {
      return
    }
    switch (event.kind) {
      case 'dispatch_lost':
        this.schedule(event)
        return
      case 'dispatch_zombie_seen':
        void this.supersede(event)
        return
      case 'dispatch_recovered':
      case 'dispatch_restarted':
        // Back before anyone re-placed it, or back on its own disk: re-placing would run it twice.
        this.cancel(event.dispatchId)
    }
  }

  /**
   * Only a parked pool pod is proven gone (its pod deleted): its work moves at once. Silence alone
   * may hide a worker still running (a partition), so after a grace the Run is told how to recover.
   */
  private observeAway(away: ServerAwayEvent): void {
    const parked = away.awayReason === 'pool_suspended' && parkedPoolPods().has(away.environmentId)
    const grace = parked ? 0 : AWAY_GRACE_MS.get(away.awayReason ?? '')
    if (grace === undefined) {
      return
    }
    for (const dispatchId of away.dispatchIds) {
      this.afterAway(dispatchId, away.environmentId, grace, parked)
    }
  }

  private afterAway(
    dispatchId: string,
    environmentId: string,
    graceMs: number,
    parked: boolean
  ): void {
    const db = this.deps.runtime.getOrchestrationDb()
    const record = getRemoteDispatch(db, dispatchId)
    // An automation's run places itself again by its own retries.
    if (!record || this.pending.has(dispatchId) || isFleetRunDispatch(db, dispatchId)) {
      return
    }
    const event = {
      kind: 'dispatch_lost' as const,
      dispatchId,
      taskId: record.task_id,
      environmentId
    }
    const timer = this.deps.setTimer(() => {
      this.pending.delete(dispatchId)
      // Lost meanwhile (the owner confirmed it): its own dispatch_lost found this timer pending.
      const lost = stillLost(this.deps.runtime, dispatchId)
      if (lost && parked) {
        void this.resume(event)
      } else if (lost) {
        this.schedule(event)
      } else if (serverLeaseStates(this.deps.runtime).get(environmentId) === 'away') {
        // Not back within the grace, and not proven stopped: only its owner can call it gone.
        noticeAwayNotReplaced(this.deps.runtime, event)
      }
    }, graceMs)
    this.pending.set(dispatchId, timer)
  }

  private schedule(event: DispatchLeaseEvent): void {
    if (
      this.pending.has(event.dispatchId) ||
      isFleetRunDispatch(this.deps.runtime.getOrchestrationDb(), event.dispatchId)
    ) {
      return
    }
    const used = this.tries.get(event.dispatchId) ?? 0
    const delay = AUTO_RESUME_BACKOFF_MS[used]
    if (delay === undefined) {
      console.warn('[orchestration] lost worker not resumed again: attempts used up', event)
      this.tries.delete(event.dispatchId)
      noticeResumeGaveUp(this.deps.runtime, event, takeResumeRefusal(event.dispatchId))
      return
    }
    this.tries.set(event.dispatchId, used + 1)
    const timer = this.deps.setTimer(() => {
      this.pending.delete(event.dispatchId)
      void this.resume(event)
    }, delay)
    this.pending.set(event.dispatchId, timer)
  }

  private cancel(dispatchId: string): void {
    this.pending.get(dispatchId)?.cancel()
    this.pending.delete(dispatchId)
    this.settle(dispatchId)
  }

  private settle(dispatchId: string): void {
    this.tries.delete(dispatchId)
    takeResumeRefusal(dispatchId)
  }

  private async resume(event: DispatchLeaseEvent): Promise<void> {
    try {
      await this.resumeOnce(event)
    } catch (error) {
      console.warn('[orchestration] resuming a lost worker threw', event.dispatchId, error)
      this.schedule(event)
    }
  }

  private async resumeOnce(event: DispatchLeaseEvent): Promise<void> {
    const { runtime } = this.deps
    // The lease may have recovered or been settled while this waited.
    if (!stillLost(runtime, event.dispatchId)) {
      this.settle(event.dispatchId)
      return
    }
    const candidates = await this.deps.candidates(event)
    console.info('[orchestration] resuming a lost worker', event.dispatchId, { candidates })
    for (const target of candidates) {
      try {
        await replaceWithinDeadline(runtime, this.deps.setTimer, {
          dispatchId: event.dispatchId,
          target,
          from: moveCallerForTask(runtime, event.taskId, AUTO_RESUME_CALLER)
        })
        this.settle(event.dispatchId)
        return
      } catch (error) {
        // Refused before anything ran (no agent CLI there, no project): the next server may take it.
        noteResumeRefusal(event.dispatchId, `${target}: ${errorMessage(error)}`)
        console.warn('[orchestration] resuming a lost worker failed', event.dispatchId, target)
      }
    }
    this.schedule(event)
  }

  /**
   * A host woke with this worker frozen: let it go on when its Task is still its own and not being
   * moved, else fence and stop it there (the Task continues elsewhere).
   */
  private async answerWake(
    dispatchId: string,
    environmentId: string,
    wokeAt: string | undefined
  ): Promise<void> {
    const { runtime } = this.deps
    const db = runtime.getOrchestrationDb()
    const record = getRemoteDispatch(db, dispatchId)
    const link = record ? getRemoteRunLink(db, record.conversation_id) : undefined
    // Only a worker placed on the host that woke, for a hold the event named, is answered.
    if (!record || !link || record.environment_id !== environmentId || !wokeAt) {
      return
    }
    const move = getTaskMoveGeneration(db, record.task_id)
    const generation = move?.generation ?? 0
    const movedOn =
      record.task_settled_here !== 0 ||
      (move !== undefined && (move.current_dispatch_id !== dispatchId || move.state !== 'idle'))
    const lease = federationLeases(runtime)?.getDispatchLease(dispatchId)
    // The restart hold fences the old copy until the archived retry settles the attempt.
    if (lease?.reason === 'pool_pod_recreated' && record.task_settled_here === 0) {
      return
    }
    if (!movedOn) {
      this.cancel(dispatchId)
    }
    const call = (method: string, params: WakeCallParams) =>
      callRemoteOwnedServer(runtime, link, {
        method,
        params,
        timeoutMs: SUPERSEDE_TIMEOUT_MS,
        whileLink: ['open', 'cancel_owed', 'closed']
      })
    try {
      if (movedOn) {
        await call('orchestration.sessionArchiveSupersede', { dispatch: dispatchId, generation })
      }
      await call('orchestration.wakeAnswer', {
        dispatch: dispatchId,
        generation,
        verdict: movedOn ? 'superseded' : 'go',
        // Binds the answer to this hold; a later wake is answered on its own.
        wokeAt
      })
    } catch (error) {
      console.warn('[orchestration] answering a woken worker failed', dispatchId, error)
    }
  }

  /** The old copy answered after its Task moved on: fence and stop it there. */
  private async supersede(event: DispatchLeaseEvent): Promise<void> {
    const { runtime } = this.deps
    const db = runtime.getOrchestrationDb()
    const record = getRemoteDispatch(db, event.dispatchId)
    const link = record ? getRemoteRunLink(db, record.conversation_id) : undefined
    const generation = getTaskMoveGeneration(db, event.taskId)?.generation
    if (!link || generation === undefined) {
      return
    }
    noteWorkerSuperseded(db, { conversationId: link.conversation_id, dispatchId: event.dispatchId })
    const hold = readServerLease(db, event.environmentId)?.wakeHolds.find(
      (candidate) => candidate.dispatchId === event.dispatchId
    )
    if (hold) {
      await this.answerWake(event.dispatchId, event.environmentId, hold.wokeAt)
      return
    }
    await callRemoteOwnedServer(runtime, link, {
      method: 'orchestration.sessionArchiveSupersede',
      params: { dispatch: event.dispatchId, generation },
      timeoutMs: SUPERSEDE_TIMEOUT_MS,
      whileLink: ['open', 'cancel_owed', 'closed']
    }).catch((error: unknown) =>
      console.warn('[orchestration] stopping a replaced worker failed', event.dispatchId, error)
    )
  }
}

const autoResumes = new WeakMap<OrcaRuntimeService, WorkerAutoResume>()

/** Stops this runtime's auto-resume (the fleet was turned off); ensureWorkerAutoResume starts it again. */
export function stopWorkerAutoResume(runtime: OrcaRuntimeService): void {
  autoResumes.get(runtime)?.stop()
}

/** Starts this runtime's auto-resume once its lease monitor exists; a no-op on builds without one. */
export function ensureWorkerAutoResume(runtime: OrcaRuntimeService): void {
  const existing = autoResumes.get(runtime)
  if (existing) {
    existing.start()
    return
  }
  const resume = new WorkerAutoResume({
    runtime,
    setTimer: (run, delayMs) => {
      const handle = setTimeout(run, delayMs)
      handle.unref?.()
      return { cancel: () => clearTimeout(handle) }
    },
    candidates: (event) => resumeCandidates(runtime, event)
  })
  autoResumes.set(runtime, resume)
  resume.start()
}
