import type { AgentJournalItemBody } from '#shared/agent-session/journal/agent-session-journal-types'
import { chatWorkerDispatches } from './chat-worker-error-escalation'
import {
  reportWorkerModelWait,
  WORKER_MODEL_WAIT_MS,
  WORKER_MODEL_WAIT_FOLLOWUP_MS,
  WORKER_QUIET_TOOL_WAIT_MS,
  type WorkerModelWaitNotice
} from './worker-model-wait-report'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'
import { resolveHostOwnedSetting } from '#shared/settings/host-owned-settings'
import type { WorkerInactivitySettings } from '#shared/orchestration/workers/worker-inactivity-settings'

export type ChatWorkerWaitLimits = { modelWaitMs: number; quietToolWaitMs: number }

// A command can hang too, so its silence is still reported, only later.
const BACKGROUND_COMMAND_WAIT_MS = 60 * 60_000

export type ChatWorkerModelWaitDeps = WorkerTurnStopReportDeps & {
  isWaitingForQuestion?: (dispatchId: string) => boolean
  getWaitLimits?: () => ChatWorkerWaitLimits
}

export function initialWaitLimit(
  toolRunning: boolean,
  limits: ChatWorkerWaitLimits | undefined
): number {
  return toolRunning
    ? (limits?.quietToolWaitMs ?? WORKER_QUIET_TOOL_WAIT_MS)
    : (limits?.modelWaitMs ?? WORKER_MODEL_WAIT_MS)
}

export function withWaitLimits(
  deps: WorkerTurnStopReportDeps,
  getSettings: () => WorkerInactivitySettings | undefined
): ChatWorkerModelWaitDeps {
  return {
    ...deps,
    getWaitLimits: () => {
      const settings = getSettings() ?? {}
      return {
        modelWaitMs:
          resolveHostOwnedSetting(settings, 'orchestrationWorkerNoProgressMinutes') * 60_000,
        quietToolWaitMs:
          resolveHostOwnedSetting(settings, 'orchestrationWorkerToolQuietMinutes') * 60_000
      }
    }
  }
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

type ChatWorkerModelWaitElapsedState = ChatWorkerModelWaitReportState & {
  turnKey: string
  turnItemId?: string
  /** When the silence began, by the wall clock. */
  silentSince: number
  lastRetry?: string
  earlyWaitingReported: boolean
  quietReported: boolean
}

export function nextChatWorkerWaitCheck(
  state: ChatWorkerModelWaitElapsedState,
  toolName: string | undefined,
  waitedMs: number,
  suppressed: boolean
): number {
  if (suppressed) {
    // Poll for completion so the next check can restart silence at the actual end.
    return Math.min(WORKER_MODEL_WAIT_MS, BACKGROUND_COMMAND_WAIT_MS - waitedMs)
  }
  const untilFollowup = WORKER_MODEL_WAIT_FOLLOWUP_MS - waitedMs
  return !toolName &&
    state.turnItemId !== undefined &&
    state.earlyWaitingReported &&
    untilFollowup > 0
    ? Math.min(WORKER_MODEL_WAIT_MS, untilFollowup)
    : WORKER_MODEL_WAIT_MS
}

export function reportChatWorkerModelWaitElapsed(
  deps: ChatWorkerModelWaitDeps,
  sessionId: string,
  state: ChatWorkerModelWaitElapsedState,
  toolName: string | undefined,
  waitedMs: number
): boolean {
  const followupDue =
    !toolName && state.turnItemId !== undefined && waitedMs >= WORKER_MODEL_WAIT_FOLLOWUP_MS
  clearChatWorkerModelWaitStalls(state)
  if (
    !toolName &&
    waitedMs < BACKGROUND_COMMAND_WAIT_MS &&
    deps.chatRunsInTurnBackgroundCommand?.(sessionId)
  ) {
    return true
  }
  const onStallRecorded = (clear: () => void): void => {
    state.clearStalls.add(clear)
  }

  // At the maximum inactivity limit, both notices can become due in the same check.
  if (!followupDue || !state.earlyWaitingReported) {
    const sent = reportChatWorkerModelWait(deps, sessionId, state, {
      kind: toolName ? 'tool-quiet' : 'waiting',
      stretchKey: `${state.turnKey}:${state.silentSince}`,
      since: state.silentSince,
      waitedMs,
      ...(toolName ? { toolName } : { lastSeen: state.lastRetry }),
      onStallRecorded
    })
    state.quietReported = !!toolName && sent
    if (!toolName && sent) {
      state.earlyWaitingReported = true
    }
  }

  if (followupDue && state.earlyWaitingReported) {
    reportChatWorkerModelWait(deps, sessionId, state, {
      kind: 'waiting-followup',
      stretchKey: `${sessionId}:${state.turnItemId}`,
      since: state.silentSince,
      waitedMs,
      onStallRecorded
    })
  }
  return false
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
