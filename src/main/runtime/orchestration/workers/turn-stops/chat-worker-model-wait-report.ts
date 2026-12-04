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
}

export function clearChatWorkerModelWaitStalls(state: ChatWorkerModelWaitReportState): void {
  for (const clear of state.clearStalls) {
    clear()
  }
  state.clearStalls.clear()
}

/** True once every open Dispatch has this notice in mail, or end when ownership is gone. */
export function reportChatWorkerModelWait(
  deps: ChatWorkerModelWaitDeps,
  sessionId: string,
  state: ChatWorkerModelWaitReportState,
  notice: Omit<WorkerModelWaitNotice, 'from'>,
  reported: boolean
): boolean | 'end' {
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
            (notice.kind === 'tool-quiet' ||
              canReportWorkerModelWait(db, { kind: 'local', dispatch }))
        )
      if (unchanged) {
        return true
      }
      clearChatWorkerModelWaitStalls(state)
    }
    if (
      notice.kind === 'tool-quiet' &&
      owners.some(
        ({ dispatch }) =>
          deps.isWaitingForMail(`dispatch:${dispatch.id}`) ||
          deps.isWaitingForQuestion?.(dispatch.id)
      )
    ) {
      return false
    }
    let sent = true
    for (const { dispatch, from } of owners) {
      sent =
        reportWorkerModelWait(db, { kind: 'local', dispatch }, { ...notice, from }, deps) && sent
    }
    if (sent && notice.kind !== 'retrying') {
      state.reportedOwners = new Set(owners.map(({ dispatch }) => dispatch.id))
    }
    return sent
  } catch (error) {
    console.warn('[orchestration] chat model-wait report failed', sessionId, error)
    return false
  }
}
