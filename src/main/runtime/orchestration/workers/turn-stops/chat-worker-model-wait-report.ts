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

export type ChatWorkerModelWaitElapsedState = ChatWorkerModelWaitReportState & {
  turnKey: string
  turnItemId?: string
  turnStartedAt?: number
  activityAt: number
  lastRetry?: string
  earlyWaitingReported: boolean
  quietReported: boolean
}

/** The lead's own background command from this turn is still running. */
function runsBackgroundCommand(
  deps: ChatWorkerModelWaitDeps,
  sessionId: string,
  { turnItemId, turnStartedAt }: ChatWorkerModelWaitElapsedState
): boolean {
  if (turnItemId === undefined || turnStartedAt === undefined) {
    return false
  }
  const children = deps.readChatChildWork?.(sessionId) ?? []
  return children.some(
    (child) =>
      child.kind === 'command' &&
      child.membership === 'live' &&
      child.state === 'working' &&
      child.residency === 'background' &&
      child.parentChildWorkId === undefined &&
      child.firstObservedAt >= turnStartedAt
  )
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
  if (
    !toolName &&
    waitedMs < BACKGROUND_COMMAND_WAIT_MS &&
    runsBackgroundCommand(deps, sessionId, state)
  ) {
    return
  }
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
