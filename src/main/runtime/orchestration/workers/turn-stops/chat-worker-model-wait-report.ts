import { chatWorkerDispatches } from './chat-worker-error-escalation'
import {
  canReportWorkerModelWait,
  reportWorkerModelWait,
  type WorkerModelWaitNotice
} from './worker-model-wait-report'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'

export type ChatWorkerModelWaitDeps = WorkerTurnStopReportDeps & {
  isWaitingForQuestion?: (dispatchId: string) => boolean
}

export type ChatWorkerModelWaitReportState = {
  clearStalls: Set<() => void>
  reportedOwners: Set<string>
  stopSuppressed?: boolean
}

export function clearChatWorkerModelWaitStalls(state: ChatWorkerModelWaitReportState): void {
  for (const clear of state.clearStalls) {
    clear()
  }
  state.clearStalls.clear()
}

/** True once eligible Dispatches have the notice, or end when ownership is gone. */
export function reportChatWorkerModelWait(
  deps: ChatWorkerModelWaitDeps,
  sessionId: string,
  state: ChatWorkerModelWaitReportState,
  notice: Omit<WorkerModelWaitNotice, 'from'>,
  reported: boolean
): boolean | 'end' {
  if (state.stopSuppressed) {
    return false
  }
  try {
    const db = deps.getDb()
    const owners = db ? chatWorkerDispatches(sessionId, db) : []
    if (!db || owners.length === 0) {
      return 'end'
    }
    if (reported) {
      const unchanged =
        owners.length === state.reportedOwners.size &&
        owners.every(
          ({ dispatch }) =>
            state.reportedOwners.has(dispatch.id) &&
            canReportWorkerModelWait(db, { kind: 'local', dispatch })
        )
      if (unchanged) {
        return true
      }
      clearChatWorkerModelWaitStalls(state)
    }
    const quietToolPaused =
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
        quietToolPaused
      )
      if (result === 'stopping') {
        stopping++
      } else {
        sent &&= result
      }
    }
    if (stopping === owners.length) {
      state.stopSuppressed = true
      return false
    }
    if (sent && notice.kind === 'waiting') {
      state.reportedOwners = new Set(owners.map(({ dispatch }) => dispatch.id))
    }
    return sent
  } catch (error) {
    console.warn('[orchestration] chat model-wait report failed', sessionId, error)
    return false
  }
}
