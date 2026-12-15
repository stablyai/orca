import type { AgentChildWorkRecord } from '../../../../../shared/agent-status/child-work/agent-status-child-work'
import { chatWorkerDispatches } from './chat-worker-error-escalation'
import {
  reportWorkerModelWait,
  WORKER_MODEL_WAIT_FOLLOWUP_MS,
  type WorkerModelWaitNotice
} from './worker-model-wait-report'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'

// A long-running command can itself hang. Keep the two-hour follow-up separate.
const BACKGROUND_COMMAND_GRACE_MS = 60 * 60_000

type CommandEvidence = Pick<
  AgentChildWorkRecord,
  'kind' | 'membership' | 'state' | 'residency' | 'parentChildWorkId' | 'firstObservedAt'
>

export type ChatWorkerModelWaitDeps = WorkerTurnStopReportDeps & {
  readChildWork?: (sessionId: string) => readonly CommandEvidence[]
  isWaitingForQuestion?: (dispatchId: string) => boolean
}

export type ChatWorkerModelWaitReportState = {
  turnItemId?: string
  turnStartedAt?: number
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

export type ChatWorkerModelWaitElapsedState = ChatWorkerModelWaitReportState & {
  turnKey: string
  activityAt: number
  lastRetry?: string
  earlyWaitingReported: boolean
  quietReported: boolean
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
  const sent = reportChatWorkerModelWait(deps, sessionId, state, {
    kind: toolName ? 'tool-quiet' : followup ? 'waiting-followup' : 'waiting',
    stretchKey: followup
      ? `${sessionId}:${state.turnItemId}`
      : `${state.turnKey}:${state.activityAt}`,
    waitedMs,
    ...(toolName ? { toolName } : followup ? {} : { lastSeen: state.lastRetry }),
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
    const startedAt = state.turnStartedAt
    if (
      notice.kind === 'waiting' &&
      (notice.waitedMs ?? 0) < BACKGROUND_COMMAND_GRACE_MS &&
      state.turnItemId !== undefined &&
      startedAt !== undefined &&
      deps
        .readChildWork?.(sessionId)
        .some(
          (child) =>
            child.kind === 'command' &&
            child.membership === 'live' &&
            child.state === 'working' &&
            child.residency === 'background' &&
            child.parentChildWorkId === undefined &&
            child.firstObservedAt >= startedAt
        )
    ) {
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
