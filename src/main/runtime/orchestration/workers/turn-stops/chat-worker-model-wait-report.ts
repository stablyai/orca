import type { AgentJournalItemBody } from '#shared/agent-session/journal/agent-session-journal-types'
import { chatWorkerDispatches } from './chat-worker-error-escalation'
import {
  reportWorkerModelWait,
  WORKER_MODEL_WAIT_FOLLOWUP_MS,
  type WorkerModelWaitNotice
} from './worker-model-wait-report'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'

// A command can hang too, so its silence is still reported, only later.
const BACKGROUND_COMMAND_WAIT_MS = 60 * 60_000

export type ChatWorkerModelWaitDeps = WorkerTurnStopReportDeps & {
  isWaitingForQuestion?: (dispatchId: string) => boolean
}

export type ChatWorkerModelWaitReportState = {
  clearStalls: Set<() => void>
  stopSuppressed: boolean
  end: () => void
}

export function clearChatWorkerModelWaitStalls(state: ChatWorkerModelWaitReportState): void {
  for (const clear of state.clearStalls) {
    clear()
  }
  state.clearStalls.clear()
}

/** When a planned sleep that outlasts `silentSince` ends, or ended; it writes no journal row. */
export function chatSleepEndAfter(
  deps: ChatWorkerModelWaitDeps,
  sessionId: string,
  silentSince: number
): number | undefined {
  const sleepEnd = deps.chatSleepingUntil?.(sessionId) ?? 0
  return sleepEnd > silentSince ? sleepEnd : undefined
}

type ChatWorkerModelWaitElapsedState = ChatWorkerModelWaitReportState & {
  turnKey: string
  turnItemId?: string
  /** When the silence began, by the wall clock. */
  silentSince: number
  lastRetry?: string
  earlyWaitingReported: boolean
  quietReported: boolean
  /** The last tool scan failed: no tool seen running proves no hang. */
  toolsUnread?: boolean
}

export function reportChatWorkerModelWaitElapsed(
  deps: ChatWorkerModelWaitDeps,
  sessionId: string,
  state: ChatWorkerModelWaitElapsedState,
  toolName: string | undefined,
  waitedMs: number
): void {
  const followup =
    !toolName &&
    state.turnItemId !== undefined &&
    state.earlyWaitingReported &&
    waitedMs >= WORKER_MODEL_WAIT_FOLLOWUP_MS
  clearChatWorkerModelWaitStalls(state)
  const { silentSince } = state
  if (
    !toolName &&
    waitedMs < BACKGROUND_COMMAND_WAIT_MS &&
    deps.chatRunsInTurnBackgroundCommand?.(sessionId)
  ) {
    return
  }
  const sent = reportChatWorkerModelWait(deps, sessionId, state, {
    kind: toolName ? 'tool-quiet' : followup ? 'waiting-followup' : 'waiting',
    stretchKey: followup
      ? `${sessionId}:${state.turnItemId}`
      : `${state.turnKey}:${state.silentSince}`,
    since: state.silentSince,
    waitedMs,
    ...(toolName ? { toolName } : followup ? {} : { lastSeen: state.lastRetry }),
    stillSilent: () => chatSleepEndAfter(deps, sessionId, silentSince) === undefined,
    ...(state.toolsUnread ? { toolsUnread: true as const } : {}),
    onStallRecorded: (clear) => state.clearStalls.add(clear)
  })
  if (!toolName && !followup && sent) {
    state.earlyWaitingReported = true
  }
  state.quietReported = !!toolName && sent
}

export function reportChatWorkerModelWait(
  deps: ChatWorkerModelWaitDeps,
  sessionId: string,
  state: ChatWorkerModelWaitReportState,
  notice: Omit<WorkerModelWaitNotice, 'from'>
): boolean {
  if (state.stopSuppressed) {
    return false
  }
  try {
    const db = deps.getDb()
    const owners = db ? chatWorkerDispatches(sessionId, db) : []
    if (!db || owners.length === 0) {
      state.end()
      return false
    }
    const paused =
      (notice.kind === 'tool-quiet' || notice.kind === 'waiting-followup') &&
      owners.some(
        ({ dispatch }) =>
          deps.isWaitingForMail(`dispatch:${dispatch.id}`) ||
          deps.isWaitingForQuestion?.(dispatch.id)
      )
    let sent = true
    let stopping = 0
    for (const { dispatch, from } of owners) {
      const result = reportWorkerModelWait(
        db,
        { kind: 'local', dispatch },
        { ...notice, from },
        deps,
        paused
      )
      if (result === 'stopping') {
        stopping++
      } else {
        sent &&= result
      }
    }
    state.stopSuppressed = stopping === owners.length
    return sent && !state.stopSuppressed
  } catch (error) {
    console.warn('[orchestration] chat model-wait report failed', sessionId, error)
    return false
  }
}

/** The progress note of a provider retry, kept only while the provider is retrying. */
export class ChatWorkerRetryNote {
  private recorded = false
  private readonly clears = new Set<() => void>()

  record(
    deps: ChatWorkerModelWaitDeps,
    sessionId: string,
    state: ChatWorkerModelWaitReportState,
    stretchKey: string,
    lastSeen: string
  ): void {
    this.recorded ||= reportChatWorkerModelWait(deps, sessionId, state, {
      kind: 'retrying',
      stretchKey,
      lastSeen,
      onRetryRecorded: (clear) => this.clears.add(clear)
    })
  }

  /** Only a model answer ends a retry: a person's message or a notice can arrive during one. */
  endIfAnswered(body: AgentJournalItemBody): void {
    if (
      body.kind === 'tool-call' ||
      (body.kind === 'message' && (body.role === 'assistant' || body.role === 'reasoning'))
    ) {
      this.end()
    }
  }

  end(): void {
    this.recorded = false
    // Newest first: a later record of the same retry replaced an earlier one.
    for (const clear of [...this.clears].toReversed()) {
      try {
        clear()
      } catch (error) {
        console.warn('[orchestration] clearing a retry note failed', error)
      }
    }
    this.clears.clear()
  }
}
