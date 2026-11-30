import type { AgentPaneChange } from '../../../../agent-hooks/observations/agent-transition-detector'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  agentBackgroundWait,
  agentLeadTurnFailedUnderChildWork
} from '../../../../../shared/agent-status/lifecycle/agent-background-wait'
import { structuredAgentSessionIdOfTab } from '../../../../../shared/agent-session/view/structured-agent-session-tab'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { AGENT_DONE_QUIET_MS } from '../../../../../shared/agent-status/lifecycle/agent-transitions'
import { rowsShowWait } from './worker-background-wait-rows'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  readWorkerPresence,
  settleWorkerRestUnreported
} from '../../db/worker-presence/worker-presence-store'
import { chatWorkerDispatches } from './chat-worker-error-escalation'
import {
  SELF_WAKE_FALLBACK_MS,
  chatBackgroundExitWake,
  heldTurnFinished,
  wakeChatWorkerAfterBackgroundExit
} from './chat-worker-background-wake'
import { resolveTerminalWorkerDispatch } from './terminal-worker-dispatch'
import { observeWorker } from './worker-presence-report'
import { terminalRequestError } from './terminal-request-error'
import {
  failedLeadTurnFence,
  type WorkerTurnStop,
  type WorkerTurnStopDispatch,
  type WorkerTurnStopReportDeps
} from './worker-turn-stop-report'

export type WorkerBackgroundWaitsDeps = WorkerTurnStopReportDeps & {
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
  private readonly failedSince = new Map<string, number>()
  /** What each waiting pane's background tasks run, for the wake that names them. */
  private readonly waitCommands = new Map<string, string[]>()
  /** Panes waiting on a self-waking agent's own wake before Orca falls back to waking it. */
  private readonly pendingFallbackWakes = new Map<
    string,
    { since: number; cancel: () => void; dispatchIds: readonly string[]; allowUnseeded?: true }
  >()

  constructor(private readonly deps: WorkerBackgroundWaitsDeps) {
    deps.onBackgroundStopRequested?.((sessionId) => this.noteChatBackgroundStop(sessionId))
  }

  /** A Stop arrived while a fallback wake was pending: cancel it and settle the stored wait durably. */
  private noteChatBackgroundStop(sessionId: string): void {
    const paneKey = chatPaneKey(sessionId)
    const pending = this.pendingFallbackWakes.get(paneKey)
    if (!pending) {
      return
    }
    this.cancelFallbackWake(paneKey)
    this.deps.setTimer(() => this.reportChatFinish(paneKey, pending.since), AGENT_DONE_QUIET_MS)
  }

  /** True while `paneKey` is still idle on the exact turn end whose fallback wake is pending. */
  hasPendingFallback(paneKey: string): boolean {
    const pending = this.pendingFallbackWakes.get(paneKey)
    if (!pending) {
      return false
    }
    const row = this.deps.readHookRow(paneKey)
    if (!row && pending.allowUnseeded) {
      return true
    }
    if (!row?.structuredHost || !heldTurnFinished(row, pending.since)) {
      this.cancelFallbackWake(paneKey)
      return false
    }
    return true
  }

  observe(change: AgentPaneChange): void {
    // A held turn's row is always working: a resting pane reads nothing unless it was waiting.
    const phase = change.kind === 'moved' ? change.to : change.phase
    const pendingFallback = this.pendingFallbackWakes.get(change.paneKey)
    if (pendingFallback) {
      if (phase !== 'done') {
        this.cancelFallbackWake(change.paneKey)
      } else {
        const row = this.deps.readHookRow(change.paneKey)
        if (
          !(pendingFallback.allowUnseeded && !row) &&
          (!row?.structuredHost || !heldTurnFinished(row, pendingFallback.since))
        ) {
          this.cancelFallbackWake(change.paneKey)
        }
      }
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
      this.cancelFallbackWake(change.paneKey)
      console.warn('[orchestration] observing a worker background wait failed', error)
    }
  }

  /** Restores a recorded wait's tracking across a restart, or clears it once its pane moved on. */
  arm(db: OrchestrationDb, dispatchId: string): void {
    const recorded = recordedWait(db, dispatchId)
    if (!recorded) {
      return
    }
    const row = recorded.paneKey ? this.deps.readHookRow(recorded.paneKey) : null
    if (!rowsShowWait(row ? [row] : [], recorded)) {
      if (
        recorded.chat &&
        recorded.fallbackPending &&
        recorded.paneKey &&
        (!row || (row.structuredHost && heldTurnFinished(row, recorded.since)))
      ) {
        // Re-arm the bounded fallback timer instead of waking immediately so kept-agent replay
        // can land first and cancel it if the agent already woke itself while Orca was closed.
        this.armPendingFallbackTimer(
          recorded.paneKey,
          { since: recorded.since, commands: recorded.commands },
          [dispatchId],
          true
        )
        return
      }
      settleWorkerRestUnreported(db, dispatchId)
      return
    }
    if (recorded.paneKey) {
      this.waitingSince.set(recorded.paneKey, recorded.since)
      if (recorded.commands?.length) {
        this.waitCommands.set(recorded.paneKey, recorded.commands)
      }
    }
  }

  /** A terminal worker's lead turn failed while its children keep the pane working: no all-clear will
   *  come for it, so it is reported now, once per failed turn. True when the row shows such a turn. */
  reportFailedLeadTurn(
    paneKey: string,
    row: AgentStatusIpcPayload | null = this.deps.readHookRow(paneKey)
  ): boolean {
    const failed = row && !row.structuredHost ? agentLeadTurnFailedUnderChildWork(row) : null
    if (!row || !failed) {
      return false
    }
    if (this.failedSince.get(paneKey) === failed.since) {
      return true
    }
    const workers = this.workersOf(paneKey, row)
    const fence = failedLeadTurnFence(failed.since)
    const requestError = terminalRequestError(row)
    for (const worker of workers) {
      observeWorker(
        worker.db,
        worker.target,
        {
          presence: 'at-rest',
          fence,
          legacyStopKey: `${paneKey}:${fence}`,
          rest: {
            from: worker.from,
            reason: 'errored',
            turnStartedAt: row.turnStartedAt,
            lastOutput: requestError ? undefined : row.lastAssistantMessage,
            ...(requestError ? { requestError } : {})
          }
        },
        this.deps
      )
    }
    // Recorded only once its rest is: the lead's next turn then reads as the end of this rest, as a wait's does.
    if (workers.length > 0) {
      this.failedSince.set(paneKey, failed.since)
      this.waitingSince.set(paneKey, failed.since)
    }
    return true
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
      for (const worker of workers) {
        observeWorker(
          worker.db,
          worker.target,
          {
            presence: 'at-rest',
            // The turn end names the wait: a restart that remints the process id is the same wait.
            fence: `background:${wait.since}`,
            legacyStopKey: `${paneKey}:background:${wait.since}`,
            rest: {
              from: worker.from,
              reason: 'background-wait',
              backgroundWait: { ...wait, paneKey, ...(row?.structuredHost ? { chat: true } : {}) },
              lastOutput: row?.lastAssistantMessage,
              turnStartedAt: row?.turnStartedAt
            }
          },
          this.deps
        )
      }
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
      if (!heldTurnFinished(row, since)) {
        return
      }
      const mode = chatBackgroundExitWake(row.agentType)
      if (mode === 'guaranteed') {
        this.deps.setTimer(() => this.reportChatFinish(paneKey, since), AGENT_DONE_QUIET_MS)
        return
      }
      const sessionId = row.tabId ? structuredAgentSessionIdOfTab(row.tabId) : null
      const userStopped =
        sessionId !== null && this.deps.backgroundStopRequestedSince?.(sessionId, since) === true
      if (mode === 'fallback' && !userStopped) {
        this.scheduleSelfWakeFallback(paneKey, row, { since, commands })
        return
      }
      if (userStopped) {
        // Settle the stored wait durably so a restart before reportChatFinish cannot wake a user-stopped task.
        for (const worker of this.workersOf(paneKey, row)) {
          if (worker.target.kind === 'local') {
            settleWorkerRestUnreported(worker.db, worker.target.dispatch.id)
          }
        }
      }
      this.wakeOrReportChatFinish(paneKey, row, { since, commands }, userStopped)
      return
    }
    // Its lead took a turn again (a finished task woke it, or mail did): the wait is over. A rest,
    // a prompt or an exit is the other edges' own news.
    if (row?.state === 'working' && row.mainAgent?.state !== 'done') {
      for (const worker of this.workersOf(paneKey, row)) {
        observeWorker(worker.db, worker.target, { presence: 'working' }, this.deps)
      }
    }
  }

  private cancelFallbackWake(paneKey: string, settleStored = true): void {
    const pending = this.pendingFallbackWakes.get(paneKey)
    if (!pending) {
      return
    }
    this.pendingFallbackWakes.delete(paneKey)
    pending.cancel()
    if (settleStored && pending.dispatchIds.length > 0) {
      try {
        const db = this.deps.getDb()
        if (db) {
          for (const dispatchId of pending.dispatchIds) {
            const wait = recordedWait(db, dispatchId)
            if (wait?.fallbackPending && wait.since === pending.since) {
              settleWorkerRestUnreported(db, dispatchId)
            }
          }
        }
      } catch (error) {
        console.warn('[orchestration] settling a cancelled background fallback failed', error)
      }
    }
  }

  /** Give a self-waking agent a short window to start its own turn; if none starts, Orca wakes it. */
  private scheduleSelfWakeFallback(
    paneKey: string,
    row: AgentStatusIpcPayload,
    wait: { since: number; commands?: string[] }
  ): void {
    this.cancelFallbackWake(paneKey, false)
    // Persist that the task actually ended so restart recovery only wakes pending fallbacks, never running tasks.
    const dispatchIds: string[] = []
    for (const worker of this.workersOf(paneKey, row)) {
      if (worker.target.kind === 'local') {
        dispatchIds.push(worker.target.dispatch.id)
      }
      observeWorker(
        worker.db,
        worker.target,
        {
          presence: 'at-rest',
          fence: `background-fallback:${wait.since}`,
          legacyStopKey: `${paneKey}:background-fallback:${wait.since}`,
          rest: {
            from: worker.from,
            reason: 'background-wait',
            backgroundWait: {
              since: wait.since,
              commands: wait.commands ?? [],
              paneKey,
              chat: true,
              fallbackPending: true
            },
            lastOutput: row.lastAssistantMessage,
            turnStartedAt: row.turnStartedAt
          }
        },
        this.deps
      )
    }
    this.armPendingFallbackTimer(paneKey, wait, dispatchIds, false)
  }

  private armPendingFallbackTimer(
    paneKey: string,
    wait: { since: number; commands?: string[] },
    dispatchIds: readonly string[],
    allowUnseeded: boolean
  ): void {
    const existing = this.pendingFallbackWakes.get(paneKey)
    const mergedDispatchIds =
      existing && existing.since === wait.since
        ? [...new Set([...existing.dispatchIds, ...dispatchIds])]
        : dispatchIds
    this.cancelFallbackWake(paneKey, false)
    const timer = this.deps.setTimer(() => {
      this.pendingFallbackWakes.delete(paneKey)
      this.fallbackWakeChat(paneKey, wait, allowUnseeded ? mergedDispatchIds : undefined)
    }, SELF_WAKE_FALLBACK_MS)
    this.pendingFallbackWakes.set(paneKey, {
      since: wait.since,
      cancel: timer.cancel,
      dispatchIds: mergedDispatchIds,
      ...(allowUnseeded ? { allowUnseeded: true as const } : {})
    })
  }

  private fallbackWakeChat(
    paneKey: string,
    wait: { since: number; commands?: string[] },
    unseededDispatchIds?: readonly string[]
  ): void {
    try {
      const row = this.deps.readHookRow(paneKey)
      if (row) {
        if (!row.structuredHost || !heldTurnFinished(row, wait.since)) {
          return
        }
        const sessionId = row.tabId ? structuredAgentSessionIdOfTab(row.tabId) : null
        const userStopped =
          sessionId !== null &&
          this.deps.backgroundStopRequestedSince?.(sessionId, wait.since) === true
        if (userStopped) {
          for (const worker of this.workersOf(paneKey, row)) {
            if (worker.target.kind === 'local') {
              settleWorkerRestUnreported(worker.db, worker.target.dispatch.id)
            }
          }
        }
        this.wakeOrReportChatFinish(paneKey, row, wait, userStopped)
        return
      }
      if (!unseededDispatchIds?.length) {
        return
      }
      // After a restart, a background chat whose daemon idle-stopped has no seeded row even after
      // the fallback window; wake its still-pending dispatch once and settle the stored wait.
      const db = this.deps.getDb()
      if (!db) {
        return
      }
      for (const dispatchId of unseededDispatchIds) {
        const recorded = recordedWait(db, dispatchId)
        if (!recorded?.fallbackPending || recorded.since !== wait.since) {
          continue
        }
        const dispatch = db.getDispatchContextById(dispatchId)
        if (
          dispatch?.status === 'dispatched' &&
          db.getWorkerDispatch(dispatch.id)?.state !== 'starting' &&
          !db.isWorkerStopRequested(dispatch.id)
        ) {
          wakeChatWorkerAfterBackgroundExit(db, dispatch, wait, this.deps)
        }
        settleWorkerRestUnreported(db, dispatchId)
      }
    } catch (error) {
      console.warn('[orchestration] fallback wake for a self-waking chat worker failed', error)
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
      const row = this.deps.readHookRow(paneKey)
      if (!row || !heldTurnFinished(row, since)) {
        return
      }
      for (const worker of this.finishedWorkersOf(paneKey, row)) {
        observeWorker(
          worker.db,
          worker.target,
          {
            presence: 'at-rest',
            fence: `background-ended:${since}`,
            legacyStopKey: `${paneKey}:background-ended:${since}`,
            rest: {
              from: worker.from,
              reason: 'finished',
              lastOutput: row.lastAssistantMessage,
              turnStartedAt: row.turnStartedAt
            }
          },
          this.deps
        )
      }
    } catch (error) {
      console.warn('[orchestration] reporting a chat background finish failed', error)
    }
  }

  /** Workers whose held turn is news: a Dispatch still starting or asked to stop is not woken. */
  private finishedWorkersOf(paneKey: string, row: AgentStatusIpcPayload): PaneWorker[] {
    return this.workersOf(paneKey, row).filter(
      (worker) =>
        worker.target.kind !== 'local' ||
        (worker.db.getWorkerDispatch(worker.target.dispatch.id)?.state !== 'starting' &&
          !worker.db.isWorkerStopRequested(worker.target.dispatch.id))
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

/** A Dispatch's undecided background wait: its turn end and pane; null for any other rest. */
function recordedWait(
  db: OrchestrationDb,
  dispatchId: string
): {
  since: number
  paneKey?: string
  chat?: true
  fallbackPending?: true
  commands?: string[]
} | null {
  const row = readWorkerPresence(db, dispatchId)
  if (!row?.report || row.presence !== 'resting') {
    return null
  }
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only observeWorker writes this column, from a stored rest; every field is checked below.
    const rest = JSON.parse(row.report) as Partial<WorkerTurnStop> | null
    const wait = rest?.reason === 'background-wait' ? rest.backgroundWait : undefined
    const commands = Array.isArray(wait?.commands)
      ? wait.commands.filter((command): command is string => typeof command === 'string')
      : undefined
    return typeof wait?.since === 'number'
      ? {
          since: wait.since,
          ...(typeof wait.paneKey === 'string' ? { paneKey: wait.paneKey } : {}),
          ...(wait.chat === true ? { chat: true as const } : {}),
          ...(wait.fallbackPending === true ? { fallbackPending: true as const } : {}),
          ...(commands?.length ? { commands } : {})
        }
      : null
  } catch {
    // An unreadable rest is decided by the presence report itself.
    return null
  }
}
