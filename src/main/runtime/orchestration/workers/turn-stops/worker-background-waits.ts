import type { AgentPaneChange } from '../../../../agent-hooks/observations/agent-transition-detector'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import {
  agentBackgroundWait,
  agentLeadTurnFailedUnderChildWork
} from '#shared/agent-status/lifecycle/agent-background-wait'
import { chatPaneKeySessionId } from '#shared/agent-session/view/structured-agent-session-projection'
import { structuredAgentSessionIdOfTab } from '#shared/agent-session/view/structured-agent-session-tab'
import { AGENT_DONE_QUIET_MS } from '#shared/agent-status/lifecycle/agent-transitions'
import { rowsShowWait } from './worker-background-wait-rows'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { settleWorkerRestUnreported } from '../../db/worker-presence/worker-presence-store'
import { chatWorkerDispatches, type ChatWorkerRunLiveness } from './chat-worker-error-escalation'
import {
  chatStillRestsSince,
  heldTurnFinished,
  wakeChatWorkerAfterBackgroundExit
} from './chat-worker-background-wake'
import {
  ChatWorkerBackgroundFallbacks,
  recordedBackgroundWait,
  type RecordedBackgroundWait
} from './chat-worker-background-fallback'
import { resolveTerminalWorkerDispatch } from './terminal-worker-dispatch'
import { isDispatchOpen, observeWorker } from './worker-presence-report'
import {
  armPendingGoneReportRetry,
  isWorkerStartOrStopUndecided
} from '../lifecycle/worker-exit-observation'
import {
  backgroundEndedObservation,
  backgroundWaitObservation,
  failedLeadTurnObservation,
  type WorkerObservationFrom
} from './background-wait-observations'
import { readChatWorkerLastMessage } from './chat-worker-turn-stops'
import {
  workerTurnStopDispatchId,
  type WorkerTurnStopDispatch,
  type WorkerTurnStopReportDeps
} from './worker-turn-stop-report'
import type { TerminalUsageLimit } from '../../../terminal/recovery/terminal-usage-limit'
import { terminalRowTurnEndedAt } from '../../../terminal/recovery/terminal-outcome-tracking'

export type WorkerBackgroundWaitsDeps = WorkerTurnStopReportDeps & {
  awaitLimitSwitch?: TerminalUsageLimit['awaitLimitSwitch']
  classifyLimit?: TerminalUsageLimit['classifyLimit']
  readHookRow: (paneKey: string) => AgentStatusIpcPayload | null
  getHandle: (paneKey: string) => string | null
  getProcessIncarnation: (handle: string) => string | null
  setTimer: (run: () => void, delayMs: number) => { cancel: () => void }
}

type PaneWorker = {
  db: OrchestrationDb
  target: WorkerTurnStopDispatch
  from: string
}

/** A worker whose turn ended while its own background tasks still run is waiting, not stopped: its
 *  Dispatch records that passive presence without waking the coordinator while the tasks run. */
export class WorkerBackgroundWaits {
  /** Panes last seen waiting, by the turn end they wait from: a repeat hook post is no new fact. */
  private readonly waitingSince = new Map<string, number>()
  /** Panes last seen with a failed lead turn under live children, by that turn's end. */
  private readonly failedSince = new Map<string, { since: number; pending?: Promise<void> }>()
  /** What each waiting pane's background tasks run, for the wake that names them. */
  private readonly waitCommands = new Map<string, string[]>()
  /** Prefetched full last message for a chat whose background wait just ended. */
  private readonly chatLastMessages = new Map<string, { since: number; text?: string }>()
  private readonly fallbacks: ChatWorkerBackgroundFallbacks

  constructor(private readonly deps: WorkerBackgroundWaitsDeps) {
    this.fallbacks = new ChatWorkerBackgroundFallbacks({
      ...deps,
      workersOf: (paneKey, row) => this.workersOf(paneKey, row),
      wakeOrReportChatFinish: (paneKey, row, wait, userStopped) =>
        this.wakeOrReportChatFinish(paneKey, row, wait, userStopped),
      reportChatFinish: (paneKey, since) => this.reportChatFinish(paneKey, since)
    })
    deps.bindPendingFallback?.((paneKey) => this.hasPendingFallback(paneKey))
  }

  /** True while `paneKey` is still idle on the exact turn end whose fallback wake is pending. */
  hasPendingFallback(paneKey: string): boolean {
    return this.fallbacks.hasPending(paneKey)
  }

  observe(change: AgentPaneChange): void {
    // A held turn's row is always working: a resting pane reads nothing unless it was waiting.
    const phase = change.kind === 'moved' ? change.to : change.phase
    this.fallbacks.observePhase(change.paneKey, phase)
    if (phase !== 'done') {
      this.chatLastMessages.delete(change.paneKey)
    }
    if (phase !== 'working' && !this.waitingSince.has(change.paneKey)) {
      return
    }
    try {
      this.observePane(change.paneKey)
    } catch (error) {
      // Seen again, a wait or failure that failed to record is recorded then.
      this.waitingSince.delete(change.paneKey)
      this.failedSince.delete(change.paneKey)
      this.waitCommands.delete(change.paneKey)
      this.fallbacks.cancel(change.paneKey)
      console.warn('[orchestration] observing a worker background wait failed', error)
    }
  }

  /** Restores a recorded wait's tracking across a restart, or clears it once its pane moved on.
   *  An open Dispatch's chat still at rest on that turn stays recorded; the returned check asks whether its agent died. */
  arm(
    db: OrchestrationDb,
    dispatchId: string,
    liveness?: ChatWorkerRunLiveness
  ): (() => Promise<void>) | undefined {
    const recorded = recordedBackgroundWait(db, dispatchId)
    if (!recorded) {
      return undefined
    }
    const row = recorded.paneKey ? this.deps.readHookRow(recorded.paneKey) : null
    if (!rowsShowWait(row ? [row] : [], recorded)) {
      if (recorded.chat && recorded.paneKey && chatStillRestsSince(row, recorded.since)) {
        if (recorded.fallbackPending) {
          this.fallbacks.rearmAfterRestart(
            recorded.paneKey,
            { since: recorded.since, commands: recorded.commands },
            dispatchId
          )
          return undefined
        }
        const dispatch = db.dispatches.getDispatchContextById(dispatchId)
        if (dispatch && isDispatchOpen(db, { kind: 'local', dispatch })) {
          return () => this.reportLostWait(db, dispatchId, recorded, liveness)
        }
      }
      settleWorkerRestUnreported(db, dispatchId)
      return undefined
    }
    if (recorded.paneKey) {
      this.waitingSince.set(recorded.paneKey, recorded.since)
      if (recorded.commands?.length) {
        this.waitCommands.set(recorded.paneKey, recorded.commands)
      }
    }
    return undefined
  }

  /** A wait with no live row says nothing about the agent the terminal host may still hold. */
  private async reportLostWait(
    db: OrchestrationDb,
    dispatchId: string,
    wait: RecordedBackgroundWait,
    liveness?: ChatWorkerRunLiveness
  ): Promise<void> {
    const sessionId = wait.paneKey && chatPaneKeySessionId(wait.paneKey)
    if (!wait.paneKey || !sessionId || (await liveness?.(sessionId)) !== 'exited') {
      return
    }
    // A replay, another turn or a stop can supersede the wait while the host answers.
    if (
      recordedBackgroundWait(db, dispatchId)?.generation !== wait.generation ||
      !chatStillRestsSince(this.deps.readHookRow(wait.paneKey), wait.since)
    ) {
      return
    }
    const worker = chatWorkerDispatches(sessionId, db).find((w) => w.dispatch.id === dispatchId)
    if (
      !worker ||
      isWorkerStartOrStopUndecided(db.workerDispatches.getWorkerDispatch(dispatchId)?.state)
    ) {
      return
    }
    const fence = `background-exit:${wait.since}`
    try {
      this.observeWorkers(
        [{ db, target: { kind: 'local', dispatch: worker.dispatch }, from: worker.from }],
        (from) => ({
          presence: 'gone',
          fence,
          legacyStopKey: fence,
          // Commit the pending report before mail can roll it back; the Dispatch stays open.
          settle: () => undefined,
          gone: { from, reason: 'exited', restartsOnMail: true, lastOutput: undefined }
        })
      )
    } finally {
      armPendingGoneReportRetry(db, dispatchId, this.deps)
    }
  }

  private observeWorkers(workers: readonly PaneWorker[], observation: WorkerObservationFrom): void {
    for (const { db, target, from } of workers) {
      observeWorker(db, target, observation(from), this.deps)
    }
  }

  /** Failed leads may never get an all-clear. A limit switch gets first chance to continue. */
  reportFailedLeadTurn(
    paneKey: string,
    row: AgentStatusIpcPayload | null = this.deps.readHookRow(paneKey)
  ): boolean | Promise<void> {
    const failed = row && !row.structuredHost ? agentLeadTurnFailedUnderChildWork(row) : null
    if (!row || !failed) {
      return false
    }
    const previous = this.failedSince.get(paneKey)
    if (previous?.since === failed.since) {
      return previous.pending ?? true
    }
    const worker = this.workersOf(paneKey, row)[0]
    if (!worker) {
      return true
    }
    const move = this.deps.awaitLimitSwitch?.(paneKey, terminalRowTurnEndedAt(row))
    const record = (current: PaneWorker, reasonText?: string) => {
      const adapterLimit = move && this.deps.classifyLimit?.(row, failed.since)
      this.observeWorkers(
        [current],
        failedLeadTurnObservation(paneKey, row, failed.since, { adapterLimit, reasonText })
      )
      this.failedSince.set(paneKey, failed)
      this.waitingSince.set(paneKey, failed.since)
    }
    if (!move) {
      record(worker)
      return true
    }
    const dispatch = workerTurnStopDispatchId(worker.target)
    const incarnation = this.deps.getProcessIncarnation(worker.from)
    const pending = move
      .then((result) => {
        if (this.failedSince.get(paneKey)?.pending !== pending) {
          return
        }
        this.failedSince.delete(paneKey)
        if (result.outcome === 'superseded' || (result.outcome === 'moved' && result.continued)) {
          return
        }
        const latest = this.deps.readHookRow(paneKey)
        const current = this.workersOf(paneKey, null)[0]
        if (!current || workerTurnStopDispatchId(current.target) !== dispatch) {
          return
        }
        if (result.outcome === 'moved') {
          if (latest?.state !== 'working' && (latest?.turnStartedAt ?? 0) <= failed.since) {
            record(current)
          }
        } else if (
          latest &&
          agentLeadTurnFailedUnderChildWork(latest)?.since === failed.since &&
          this.deps.getProcessIncarnation(current.from) === incarnation
        ) {
          record(current, result.reasonText)
        }
      })
      .catch((error) => {
        console.warn('[orchestration] reporting a limited worker failed', error)
      })
    this.failedSince.set(paneKey, { ...failed, pending })
    return pending
  }

  private observePane(paneKey: string): void {
    const row = this.deps.readHookRow(paneKey)
    if (this.reportFailedLeadTurn(paneKey, row)) {
      return
    }
    this.failedSince.delete(paneKey)
    const wait = row ? agentBackgroundWait(row) : null
    if (wait) {
      if (this.waitingSince.get(paneKey) === wait.since) {
        return
      }
      const workers = this.workersOf(paneKey, row)
      // Seen again until a worker is found: a first sighting before its Dispatch resolves still counts.
      if (workers.length > 0) {
        this.waitingSince.set(paneKey, wait.since)
        this.waitCommands.set(paneKey, wait.commands)
      }
      this.observeWorkers(workers, backgroundWaitObservation(paneKey, row, wait))
      return
    }
    const since = this.waitingSince.get(paneKey)
    if (since === undefined) {
      return
    }
    this.waitingSince.delete(paneKey)
    const commands = this.waitCommands.get(paneKey)
    this.waitCommands.delete(paneKey)
    // A chat whose tasks ended without waking it is idle now: its held finish is reported after the
    // quiet period a finish gets, unless the wake turn starts by then.
    if (row?.structuredHost && row.state === 'done') {
      const sessionId = row.tabId ? structuredAgentSessionIdOfTab(row.tabId) : null
      if (sessionId) {
        const slot: { since: number; text?: string } = { since }
        this.chatLastMessages.set(paneKey, slot)
        void readChatWorkerLastMessage(sessionId, this.deps.readChatLastMessage).then((text) => {
          if (this.chatLastMessages.get(paneKey) === slot) {
            slot.text = text
          }
        })
      }
      this.fallbacks.handleChatWaitEnded(paneKey, row, { since, commands })
      return
    }
    // Its lead took a turn again (a finished task woke it, or mail did): the wait is over. A rest,
    // a prompt or an exit is the other edges' own news.
    if (row?.state === 'working' && row.mainAgent?.state !== 'done') {
      this.observeWorkers(this.workersOf(paneKey, row), () => ({ presence: 'working' }))
    }
  }

  private wakeOrReportChatFinish(
    paneKey: string,
    row: AgentStatusIpcPayload,
    wait: { since: number; commands?: string[] },
    userStopped?: boolean
  ): void {
    this.deps.setTimer(() => this.reportChatFinish(paneKey, wait.since), AGENT_DONE_QUIET_MS)
    if (!userStopped) {
      this.wakeChat(paneKey, row, wait)
    }
  }

  /** This chat's agent won't take a turn for its ended tasks, so Orca starts one through its own mail. */
  private wakeChat(
    paneKey: string,
    row: AgentStatusIpcPayload,
    wait: { since: number; commands?: string[] }
  ): void {
    try {
      const sessionId = row.tabId ? structuredAgentSessionIdOfTab(row.tabId) : null
      // A task the person stopped ended by their hand: there's nothing for the agent to pick up.
      if (
        !heldTurnFinished(row, wait.since) ||
        (sessionId && this.deps.backgroundStopRequestedSince?.(sessionId, wait.since))
      ) {
        return
      }
      // One chat runs one turn: its first open Dispatch's mail starts it.
      const worker = this.finishedWorkersOf(paneKey, row)[0]
      if (worker?.target.kind === 'local') {
        wakeChatWorkerAfterBackgroundExit(worker.db, worker.target.dispatch, wait, this.deps)
      }
    } catch (error) {
      console.warn('[orchestration] waking a chat worker after its background task failed', error)
    }
  }

  /** Still idle on the same turn end, and not failed or cut: the held turn finished. */
  private reportChatFinish(paneKey: string, since: number): void {
    try {
      const held = this.chatLastMessages.get(paneKey)
      // A newer wait's text stays for its own report.
      const cached = held?.since === since ? held : undefined
      if (cached) {
        this.chatLastMessages.delete(paneKey)
      }
      const row = this.deps.readHookRow(paneKey)
      if (!row || !heldTurnFinished(row, since)) {
        return
      }
      const lastOutput = cached?.text ?? row.lastAssistantMessage
      this.observeWorkers(
        this.finishedWorkersOf(paneKey, row),
        backgroundEndedObservation(paneKey, row, since, lastOutput)
      )
    } catch (error) {
      console.warn('[orchestration] reporting a chat background finish failed', error)
    }
  }

  /** Workers whose held turn is news: a Dispatch still starting or asked to stop is not woken. */
  private finishedWorkersOf(paneKey: string, row: AgentStatusIpcPayload): PaneWorker[] {
    return this.workersOf(paneKey, row).filter(
      (worker) =>
        worker.target.kind !== 'local' ||
        (worker.db.workerDispatches.getWorkerDispatch(worker.target.dispatch.id)?.state !==
          'starting' &&
          !worker.db.workerStops.isWorkerStopRequested(worker.target.dispatch.id))
    )
  }

  /** The open Dispatches this pane's worker runs: a terminal's by its handle, a chat's by its session. */
  private workersOf(paneKey: string, row: AgentStatusIpcPayload | null): PaneWorker[] {
    const sessionId =
      row?.structuredHost && row.tabId ? structuredAgentSessionIdOfTab(row.tabId) : null
    if (sessionId) {
      const db = this.deps.getDb()
      return db
        ? chatWorkerDispatches(sessionId, db).map(({ dispatch, from }) => ({
            db,
            target: { kind: 'local' as const, dispatch },
            from
          }))
        : []
    }
    const resolved = resolveTerminalWorkerDispatch(this.deps, paneKey)
    if (!resolved) {
      return []
    }
    return [{ db: resolved.db, target: resolved.target, from: resolved.handle }]
  }
}
