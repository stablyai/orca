// The workers a restart resume holds: each reopens or binds once, and ends bound or given up.

import { paneIdentityKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { RuntimeTerminalPromptSubmitHold } from '../../../../../shared/terminal/runtime/runtime-terminal-send-contract'
import { continueResumedWorker } from './resumed-worker-continue'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { noteQuestionEdge } from '../../db/messages/question-edges'
import {
  isWorkerRestartOffered,
  isWorkerRestartResumeOpen,
  rebindRestartedWorkerTerminal,
  type WorkerRestartResumeClaim
} from '../../db/worker-dispatch/worker-restart-resume'
import type { WorkerResumeSession } from '../../db/dispatch-context/worker-follow-up-lineage'

/** A reopen that never answers is a lost worker, not a coordinator left waiting. */
export const RESTART_RESUME_REOPEN_WAIT_MS = 90_000
/** Conversations reopened at once; a restart that took many workers starts them a few at a time. */
const RESTART_RESUME_REOPEN_CONCURRENCY = 3

export type TerminalWorkerRestartResumeDeps = {
  getDb: () => OrchestrationDb | null
  resumeWorkOnRestart: () => boolean
  /** Resumes the conversation in a new terminal of the workspace; null when it cannot. */
  reopen: (
    worktreeId: string,
    session: WorkerResumeSession,
    mutationId: string
  ) => Promise<{ handle: string } | null>
  /** Starts the pane again in its conversation, never as a shell or a fresh agent; false when it is gone. */
  startPane: (worktreeId: string, paneKey: string, session: WorkerResumeSession) => Promise<boolean>
  terminalAuthority: (
    handle: string
  ) => { paneKey: string; processIncarnation: string; hostScope?: string } | null
  handleForPane: (paneKey: string) => string | null
  /** What this pane's live agent runs, as far as its hooks have said. */
  paneConversation: (paneKey: string, sessionId: string) => 'own' | 'other' | 'unknown'
  /** The conversations this pane's live agent reported. */
  paneSessions: (paneKey: string) => readonly string[]
  /** Resolves once the resumed agent's composer takes input; false when it never does. */
  waitForAgentReady: (handle: string, agent: TuiAgent) => Promise<boolean>
  /** False when the agent provably did not start the turn, 'unobserved' when nothing shows either
   *  way; the hold when Orca left it unsubmitted. */
  sendPrompt: (
    handle: string,
    prompt: string,
    operationId: string,
    /** The prompt was submitted; its turn may not have started yet. */
    onSubmitted: () => void
  ) => Promise<boolean | 'unobserved' | { withheldFor: RuntimeTerminalPromptSubmitHold }>
  /** The continue prompt waits unsent behind a dialog or typing: its coordinator is told once. */
  reportContinueWithheld: (
    dispatchId: string,
    handle: string,
    hold: RuntimeTerminalPromptSubmitHold
  ) => Promise<void>
  /** A terminal this resume opened for a Dispatch that settled meanwhile; nobody owns its agent. */
  closeTerminal: (handle: string) => Promise<unknown>
  /** Decides again a rest the worker's report was held back for; no wait outlives its lost terminal. */
  decideHeldRest: (dispatchId: string) => void
  /** The resumed worker is up but could not be asked to continue: its coordinator hears it rests. */
  reportResting: (paneKey: string) => Promise<void>
  /** A resume now waits on a person: the restart offer is read again where it is shown. */
  offersChanged: () => void
  setTimer: (run: () => void, delayMs: number) => { cancel: () => void }
}

export type PaneRestartOwner = {
  exited: boolean
  agentExited?: boolean
  canBind: (process: string) => boolean | 'pending'
  ownsExit: () => boolean
  settled: (bound: boolean) => void
}

export type HeldWorker = {
  claim: WorkerRestartResumeClaim
  /** Today's outcome for this worker: its Dispatch fails and its coordinator hears it was lost. */
  fail: () => void
  /** The pane being started again in place, and the process it lost. */
  skipContinue?: boolean
  inPlace?: { paneKey: string; lostIncarnation: string | null; timer: { cancel: () => void } }
  /** Offered to a person: its pane's new process takes the Dispatch, but nothing asks it to go on. */
  offered?: true
  /** Replaced in place (account switch, MCP restart): does not enter startup-recovery's `resumed` set. */
  replaced?: true
  /** Held from main's restart stop: every process its restarts stopped, and whether the latest
   *  restart's start has yet to say which conversation it resumed. */
  restart?: { stopped: Set<string>; startPending: boolean; owner?: PaneRestartOwner }
  /** A person's Resume waiting on this worker: told whether its agent came back. */
  settled?: (resumed: boolean) => void
  /** That Resume's answer, which a repeat Resume shares. */
  answer?: Promise<boolean>
}

type WorkerLoss = { orcaRestarted: boolean }

export abstract class RestartResumeHolds {
  protected readonly held = new Map<string, HeldWorker>()
  protected readonly heldByPaneKey = new Map<string, { paneKey: string; ids: Set<string> }>()
  /** Each in-place hold's lost processes, so a process's exit finds its holds without visiting the rest. */
  protected readonly heldByLostProcess = new Map<string, Set<string>>()
  private readonly reopening = new Set<string>()
  /** Dispatches this start resumed: the restart's own stop report leaves them to their new terminal. */
  protected readonly resumed = new Set<string>()
  /** Why each lost worker stopped. An Orca restart stands through later losses until the worker is
   *  told; an offer keeps its entry until it is answered. */
  protected readonly losses = new Map<string, WorkerLoss>()

  holdsPane(paneKey: string): boolean {
    return !!this.heldForPane(paneKey)
  }

  deferAgentExit(dispatchId: string): boolean {
    const worker = this.held.get(dispatchId)
    const owner = worker?.restart?.owner
    if (owner && !owner.exited) {
      owner.agentExited = true
    }
    return !!worker
  }

  /** Marks an already-held in-place worker on `paneKey` so `continueResumedWorker` does not double-prompt. */
  skipContinueForHeldPane(paneKey: string): void {
    for (const id of this.heldForPane(paneKey)?.ids ?? []) {
      const worker = this.held.get(id)
      if (worker) {
        worker.skipContinue = true
      }
    }
  }

  reportRestingPane(paneKey: string): void {
    void this.deps.reportResting(paneKey)
  }
  private reopensRunning = 0
  private readonly reopenQueue: (() => void)[] = []

  constructor(protected readonly deps: TerminalWorkerRestartResumeDeps) {}

  protected heldForPane(paneKey: string) {
    return this.heldByPaneKey.get(paneIdentityKey(paneKey))
  }

  protected indexInPlaceHold(dispatchId: string, worker: HeldWorker): void {
    if (!worker.inPlace) {
      return
    }
    const { paneKey } = worker.inPlace
    const key = paneIdentityKey(paneKey)
    const pane = this.heldByPaneKey.get(key) ?? { paneKey, ids: new Set<string>() }
    pane.ids.add(dispatchId)
    this.heldByPaneKey.set(key, pane)
    for (const lostProcess of lostProcesses(worker)) {
      addIndexed(this.heldByLostProcess, lostProcess, dispatchId)
    }
  }

  /** A held worker's restart stopped `lostProcess` too. */
  protected indexLostProcess(dispatchId: string, lostProcess: string): void {
    addIndexed(this.heldByLostProcess, lostProcess, dispatchId)
  }

  protected unindexLostProcess(dispatchId: string, lostProcess: string): void {
    deleteIndexed(this.heldByLostProcess, lostProcess, dispatchId)
  }

  protected removeHeld(dispatchId: string): HeldWorker | undefined {
    const worker = this.held.get(dispatchId)
    if (!worker) {
      return undefined
    }
    this.held.delete(dispatchId)
    if (worker.inPlace) {
      const key = paneIdentityKey(worker.inPlace.paneKey)
      const pane = this.heldByPaneKey.get(key)
      if (pane?.ids.delete(dispatchId) && pane.ids.size === 0) {
        this.heldByPaneKey.delete(key)
      }
    }
    for (const lostProcess of lostProcesses(worker)) {
      deleteIndexed(this.heldByLostProcess, lostProcess, dispatchId)
    }
    return worker
  }

  /** A person dismissed this worker: no resume of it settles later. */
  forget(dispatchId: string): void {
    const worker = this.removeHeld(dispatchId)
    this.losses.delete(dispatchId)
    worker?.inPlace?.timer.cancel()
    worker?.settled?.(false)
  }

  protected async reopen(dispatchId: string): Promise<boolean> {
    const worker = this.held.get(dispatchId)
    if (!worker || this.reopening.has(dispatchId)) {
      return false
    }
    this.reopening.add(dispatchId)
    return this.inReopenSlot(() => this.reopenNow(dispatchId, worker)).finally(() =>
      this.reopening.delete(dispatchId)
    )
  }

  protected async inReopenSlot(start: () => Promise<boolean>): Promise<boolean> {
    await this.reopenSlot()
    try {
      return await start()
    } finally {
      this.reopensRunning -= 1
      this.reopenQueue.shift()?.()
    }
  }

  private reopenSlot(): Promise<void> {
    if (this.reopensRunning < RESTART_RESUME_REOPEN_CONCURRENCY) {
      this.reopensRunning += 1
      return Promise.resolve()
    }
    return new Promise((resolve) =>
      this.reopenQueue.push(() => {
        this.reopensRunning += 1
        resolve()
      })
    )
  }

  private reopenNow(dispatchId: string, worker: HeldWorker): Promise<boolean> {
    const db = this.deps.getDb()
    // Stopped, released or dismissed while it waited: nothing starts, and `giveUp` settles it.
    if (this.held.get(dispatchId) !== worker || !db || !isWorkerRestartResumeOpen(db, dispatchId)) {
      this.giveUp(dispatchId)
      return Promise.resolve(false)
    }
    const { worktreeId, session } = worker.claim
    const reopened = this.deps.reopen(worktreeId, session, `${dispatchId}:restart-resume`)
    let timedOut: (() => void) | undefined
    const timer = this.deps.setTimer(() => {
      console.warn('[orchestration] resuming a terminal worker after a restart timed out', {
        dispatchId
      })
      this.giveUp(dispatchId)
      timedOut?.()
    }, RESTART_RESUME_REOPEN_WAIT_MS)
    const resumed = reopened
      .then(async (terminal) => {
        timer.cancel()
        if (!terminal) {
          throw new Error('restart_resume_refused')
        }
        // Late, after this worker was given up: its conversation must not run unowned.
        if (this.held.get(dispatchId) !== worker) {
          await this.deps.closeTerminal(terminal.handle).catch(() => undefined)
          return false
        }
        // The tab can open as a bare shell; only an agent that came up takes the Dispatch.
        const agentUp = await this.deps.waitForAgentReady(terminal.handle, session.agent)
        const bound = agentUp
          ? this.bind(dispatchId, worker, terminal.handle, { agentReady: true })
          : Promise.reject(new Error('restart_resume_agent_not_ready'))
        return bound.catch(async (error: unknown) => {
          // The conversation runs in a terminal no Dispatch owns: close it before reporting the worker lost.
          await this.deps.closeTerminal(terminal.handle).catch(() => undefined)
          throw error
        })
      })
      .catch((error: unknown) => {
        timer.cancel()
        console.warn('[orchestration] resuming a terminal worker after a restart failed', {
          dispatchId,
          error
        })
        this.giveUp(dispatchId)
        return false
      })
    // A reopen that never answers settles as given up, not as a caller left waiting.
    return Promise.race([
      resumed,
      new Promise<boolean>((resolve) => (timedOut = () => resolve(false)))
    ])
  }

  protected async bind(
    dispatchId: string,
    worker: HeldWorker,
    handle: string,
    { agentReady = false, rebind = true }: { agentReady?: boolean; rebind?: boolean } = {}
  ): Promise<boolean> {
    if (this.held.get(dispatchId) !== worker) {
      return false
    }
    const db = this.deps.getDb()
    const authority = this.deps.terminalAuthority(handle)
    if (!db || !authority) {
      throw new Error('restart_resume_unbound')
    }
    // A Dispatch its coordinator settled meanwhile keeps that outcome.
    if (rebind && !rebindRestartedWorkerTerminal(db, { dispatchId, handle, ...authority })) {
      this.removeHeld(dispatchId)
      this.forgetLoss(dispatchId)
      worker.settled?.(false)
      if (!worker.inPlace) {
        await this.deps.closeTerminal(handle).catch(() => undefined)
      }
      return false
    }
    this.removeHeld(dispatchId)
    // Still offered: the person's Resume decides whether it goes on.
    if (worker.offered) {
      return true
    }
    // No entry: offered by an earlier run, so Orca has restarted since.
    const loss = this.losses.get(dispatchId) ?? { orcaRestarted: true }
    this.losses.set(dispatchId, loss)
    const { orcaRestarted } = loss
    if (!worker.replaced) {
      this.resumed.add(dispatchId)
    }
    worker.settled?.(true)
    // A worker at rest or at a prompt was waiting already; only a cut turn is asked to go on.
    if (worker.claim.presence !== 'working') {
      this.forgetLoss(dispatchId)
      // The restart's own pass skipped it while resuming: a report a wait held back goes out now.
      this.deps.decideHeldRest(dispatchId)
      noteQuestionEdge({ kind: 'dispatch', id: dispatchId })
      return true
    }
    if (worker.skipContinue) {
      this.forgetLoss(dispatchId)
      return true
    }
    await continueResumedWorker(this.deps, {
      dispatchId,
      handle,
      paneKey: authority.paneKey,
      agent: worker.claim.session.agent,
      agentReady,
      orcaRestarted,
      // Told now, so a later loss gives its own reason.
      onSubmitted: () => {
        loss.orcaRestarted = false
      }
    })
    // Lost again meanwhile: the new loss is its own hold's to forget.
    if (this.losses.get(dispatchId) === loss) {
      this.forgetLoss(dispatchId)
    }
    return true
  }

  protected giveUp(dispatchId: string): void {
    const worker = this.removeHeld(dispatchId)
    if (!worker) {
      return
    }
    worker.inPlace?.timer.cancel()
    worker.settled?.(false)
    console.warn('[orchestration] a terminal worker was not resumed after a restart', {
      dispatchId
    })
    if (!worker.restart?.owner || worker.restart.owner.ownsExit()) {
      worker.fail()
    }
    this.forgetLoss(dispatchId)
  }

  protected noteLoss(dispatchId: string, orcaRestarted: boolean): void {
    const earlier = this.losses.get(dispatchId)
    this.losses.set(dispatchId, { orcaRestarted: earlier?.orcaRestarted ?? orcaRestarted })
  }

  /** An offer still open needs the reason when a person resumes it. */
  private forgetLoss(dispatchId: string): void {
    if (this.losses.has(dispatchId) && !this.isOffered(dispatchId)) {
      this.losses.delete(dispatchId)
    }
  }

  protected isOffered(dispatchId: string): boolean {
    const db = this.deps.getDb()
    return db !== null && isWorkerRestartOffered(db, dispatchId)
  }
}

/** The processes an in-place hold lost: the one its pane lost, and each one a restart stopped. */
function lostProcesses(worker: HeldWorker): Iterable<string> {
  const lost = new Set(worker.restart?.stopped)
  if (worker.inPlace?.lostIncarnation) {
    lost.add(worker.inPlace.lostIncarnation)
  }
  return lost
}

function addIndexed(index: Map<string, Set<string>>, key: string, dispatchId: string): void {
  const ids = index.get(key)
  if (ids) {
    ids.add(dispatchId)
  } else {
    index.set(key, new Set([dispatchId]))
  }
}

function deleteIndexed(index: Map<string, Set<string>>, key: string, dispatchId: string): void {
  const ids = index.get(key)
  if (ids?.delete(dispatchId) && ids.size === 0) {
    index.delete(key)
  }
}
