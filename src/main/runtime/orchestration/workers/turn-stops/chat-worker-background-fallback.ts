import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { structuredAgentSessionIdOfTab } from '../../../../../shared/agent-session/view/structured-agent-session-tab'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { AGENT_DONE_QUIET_MS } from '../../../../../shared/agent-status/lifecycle/agent-transitions'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  readWorkerPresence,
  settleWorkerRestUnreported
} from '../../db/worker-presence/worker-presence-store'
import {
  SELF_WAKE_FALLBACK_MS,
  chatBackgroundExitWake,
  heldTurnFinished,
  wakeChatWorkerAfterBackgroundExit
} from './chat-worker-background-wake'
import { observeWorker } from './worker-presence-report'
import type {
  WorkerTurnStop,
  WorkerTurnStopDispatch,
  WorkerTurnStopReportDeps
} from './worker-turn-stop-report'

export type RecordedBackgroundWait = {
  since: number
  paneKey?: string
  chat?: true
  fallbackPending?: true
  commands?: string[]
}

export type FallbackPaneWorker = {
  db: OrchestrationDb
  target: WorkerTurnStopDispatch
  from: string
}

export type ChatWorkerBackgroundFallbackDeps = WorkerTurnStopReportDeps & {
  readHookRow: (paneKey: string) => AgentStatusIpcPayload | null
  setTimer: (run: () => void, delayMs: number) => { cancel: () => void }
  workersOf: (paneKey: string, row: AgentStatusIpcPayload | null) => FallbackPaneWorker[]
  wakeOrReportChatFinish: (
    paneKey: string,
    row: AgentStatusIpcPayload,
    wait: { since: number; commands?: string[] },
    userStopped?: boolean
  ) => void
  reportChatFinish: (paneKey: string, since: number) => void
}

type PendingFallbackEntry = {
  since: number
  cancel: () => void
  dispatchIds: readonly string[]
  allowUnseeded?: true
}

/** Tracks bounded self-wake fallback timers for chat workers whose agent usually wakes itself. */
export class ChatWorkerBackgroundFallbacks {
  private readonly pending = new Map<string, PendingFallbackEntry>()

  constructor(private readonly deps: ChatWorkerBackgroundFallbackDeps) {
    deps.onBackgroundStopRequested?.((sessionId) => this.noteBackgroundStop(sessionId))
    deps.onBackgroundDismissed?.((sessionId) => this.noteBackgroundStop(sessionId))
  }

  /** True while `paneKey` is still idle on the exact turn end whose fallback wake is pending. */
  hasPending(paneKey: string): boolean {
    const entry = this.pending.get(paneKey)
    if (!entry) {
      return false
    }
    const row = this.deps.readHookRow(paneKey)
    if (!row && entry.allowUnseeded) {
      return true
    }
    if (!row?.structuredHost || !heldTurnFinished(row, entry.since)) {
      this.cancel(paneKey)
      return false
    }
    return true
  }

  /** Cancels a pending fallback when `paneKey` leaves `done` or advances to a newer turn. */
  observePhase(paneKey: string, phase: string): void {
    const entry = this.pending.get(paneKey)
    if (!entry) {
      return
    }
    if (phase !== 'done') {
      this.cancel(paneKey)
      return
    }
    const row = this.deps.readHookRow(paneKey)
    if (
      !(entry.allowUnseeded && !row) &&
      (!row?.structuredHost || !heldTurnFinished(row, entry.since))
    ) {
      this.cancel(paneKey)
    }
  }

  cancel(paneKey: string, settleStored = true): void {
    const entry = this.pending.get(paneKey)
    if (!entry) {
      return
    }
    this.pending.delete(paneKey)
    entry.cancel()
    if (settleStored && entry.dispatchIds.length > 0) {
      try {
        const db = this.deps.getDb()
        if (db) {
          for (const dispatchId of entry.dispatchIds) {
            const wait = recordedBackgroundWait(db, dispatchId)
            if (wait?.fallbackPending && wait.since === entry.since) {
              settleWorkerRestUnreported(db, dispatchId)
            }
          }
        }
      } catch (error) {
        console.warn('[orchestration] settling a cancelled background fallback failed', error)
      }
    }
  }

  /** Decides how to handle a chat whose background tasks ended while it sat idle on `since`. */
  handleChatWaitEnded(
    paneKey: string,
    row: AgentStatusIpcPayload,
    wait: { since: number; commands?: string[] }
  ): void {
    if (!heldTurnFinished(row, wait.since)) {
      return
    }
    const mode = chatBackgroundExitWake(row.agentType)
    if (mode === 'guaranteed') {
      this.deps.setTimer(() => this.deps.reportChatFinish(paneKey, wait.since), AGENT_DONE_QUIET_MS)
      return
    }
    const sessionId = row.tabId ? structuredAgentSessionIdOfTab(row.tabId) : null
    const suppressed = this.suppressesWake(sessionId, wait.since)
    if (mode === 'fallback' && !suppressed) {
      this.schedule(paneKey, row, wait)
      return
    }
    if (suppressed) {
      for (const worker of this.deps.workersOf(paneKey, row)) {
        if (worker.target.kind === 'local') {
          settleWorkerRestUnreported(worker.db, worker.target.dispatch.id)
        }
      }
    }
    this.deps.wakeOrReportChatFinish(paneKey, row, wait, suppressed)
  }

  /** Persist `fallbackPending` once the task actually ended, then arm the bounded fallback timer. */
  schedule(
    paneKey: string,
    row: AgentStatusIpcPayload,
    wait: { since: number; commands?: string[] }
  ): void {
    this.cancel(paneKey, false)
    const dispatchIds: string[] = []
    for (const worker of this.deps.workersOf(paneKey, row)) {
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
    this.armTimer(paneKey, wait, dispatchIds, false)
  }

  /** Re-arm the bounded fallback across restart so kept-agent replay lands before Orca wakes it. */
  rearmAfterRestart(
    paneKey: string,
    wait: { since: number; commands?: string[] },
    dispatchId: string
  ): void {
    this.armTimer(paneKey, wait, [dispatchId], true)
  }

  private armTimer(
    paneKey: string,
    wait: { since: number; commands?: string[] },
    dispatchIds: readonly string[],
    allowUnseeded: boolean
  ): void {
    const existing = this.pending.get(paneKey)
    const mergedDispatchIds =
      existing && existing.since === wait.since
        ? [...new Set([...existing.dispatchIds, ...dispatchIds])]
        : dispatchIds
    this.cancel(paneKey, false)
    const timer = this.deps.setTimer(() => {
      this.pending.delete(paneKey)
      this.fire(paneKey, wait, allowUnseeded ? mergedDispatchIds : undefined)
    }, SELF_WAKE_FALLBACK_MS)
    this.pending.set(paneKey, {
      since: wait.since,
      cancel: timer.cancel,
      dispatchIds: mergedDispatchIds,
      ...(allowUnseeded ? { allowUnseeded: true as const } : {})
    })
  }

  // Session-scoped (matching WorkerBackgroundWaits): suppresses exit mail without blocking reportChatFinish.
  private suppressesWake(sessionId: string | null, since: number): boolean {
    return (
      sessionId !== null &&
      (this.deps.backgroundStopRequestedSince?.(sessionId, since) === true ||
        this.deps.backgroundDismissedSince?.(sessionId, since) === true)
    )
  }

  private noteBackgroundStop(sessionId: string): void {
    const paneKey = chatPaneKey(sessionId)
    const entry = this.pending.get(paneKey)
    if (!entry) {
      return
    }
    this.cancel(paneKey)
    this.deps.setTimer(() => this.deps.reportChatFinish(paneKey, entry.since), AGENT_DONE_QUIET_MS)
  }

  private fire(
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
        const suppressed = this.suppressesWake(sessionId, wait.since)
        if (suppressed) {
          for (const worker of this.deps.workersOf(paneKey, row)) {
            if (worker.target.kind === 'local') {
              settleWorkerRestUnreported(worker.db, worker.target.dispatch.id)
            }
          }
        }
        this.deps.wakeOrReportChatFinish(paneKey, row, wait, suppressed)
        return
      }
      if (!unseededDispatchIds?.length) {
        return
      }
      const db = this.deps.getDb()
      if (!db) {
        return
      }
      for (const dispatchId of unseededDispatchIds) {
        const recorded = recordedBackgroundWait(db, dispatchId)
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
}

/** A Dispatch's undecided background wait: its turn end and pane; null for any other rest. */
export function recordedBackgroundWait(
  db: OrchestrationDb,
  dispatchId: string
): RecordedBackgroundWait | null {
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
