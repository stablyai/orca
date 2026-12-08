import { chatWorkerDispatches } from './chat-worker-error-escalation'
import { reportWorkerModelWait, type WorkerModelWaitNotice } from './worker-model-wait-report'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'

export type ChatWorkerModelWaitDeps = WorkerTurnStopReportDeps & {
  isWaitingForQuestion?: (dispatchId: string) => boolean
  readChatAgent?: (sessionId: string) => string | undefined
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
      notice.kind === 'tool-quiet' &&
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
