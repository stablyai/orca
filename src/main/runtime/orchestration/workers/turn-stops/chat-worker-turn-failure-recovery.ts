import { setTimeout as delay } from 'node:timers/promises'
import type { StructuredAgentSessionRequestFailure } from '../../../../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { clearedInto } from '../../addressing/session-lineage/structured-session-lineage'
import { readStructuredAgentSessionRecord } from '../../terminal-authority/structured-sessions/structured-worker-authority'
import {
  settleFailedWorkerTurn,
  turnFailureReportId,
  type TurnFailureSettlement,
  type WorkerTurnFailure
} from './worker-turn-failure-settlement'
import {
  workerTurnStopDispatchId,
  type WorkerTurnStopDispatch,
  type WorkerTurnStopReportDeps
} from './worker-turn-stop-report'

const RETRY_DELAYS_MS = [250, 500, 1_000, 2_000, 4_000, 8_000, 16_000]
type Recovery = { pending: Set<string>; lifetime: AbortController; stopWatching: () => void }
const recovering = new WeakMap<OrchestrationDb, Recovery>()

export function cancelChatWorkerTurnRecovery(db: OrchestrationDb | null): void {
  const recovery = db && recovering.get(db)
  if (recovery) {
    recovering.delete(db)
    recovery.stopWatching()
    recovery.lifetime.abort()
  }
}

export async function settleCurrentChatWorkerTurn(
  db: OrchestrationDb,
  { sessionId, turn }: Pick<StructuredAgentSessionRequestFailure, 'sessionId' | 'turn'>,
  target: WorkerTurnStopDispatch,
  failure: WorkerTurnFailure,
  deps: WorkerTurnStopReportDeps,
  currentTarget: () => WorkerTurnStopDispatch | undefined,
  reportRest: (target: WorkerTurnStopDispatch) => void
): Promise<void> {
  const id = turnFailureReportId(workerTurnStopDispatchId(target), failure.turnKey)
  let recovery = recovering.get(db)
  if (!turn || turn.superseded.aborted || recovery?.pending.has(id)) {
    return
  }
  if (!recovery) {
    recovery = {
      pending: new Set(),
      lifetime: new AbortController(),
      stopWatching: db.onClose(() => cancelChatWorkerTurnRecovery(db))
    }
    recovering.set(db, recovery)
  }
  const { lifetime, pending } = recovery
  pending.add(id)
  const signal = AbortSignal.any([turn.superseded, lifetime.signal])
  const attempt = async (): Promise<TurnFailureSettlement | undefined> => {
    let result: TurnFailureSettlement | undefined
    await turn.runIfCurrent(() => {
      if (signal.aborted || deps.getDb() !== db) {
        return
      }
      const record = readStructuredAgentSessionRecord(sessionId)
      if (record && clearedInto(record)) {
        return
      }
      const current = currentTarget()
      if (current) {
        result = settleFailedWorkerTurn(db, current, failure, deps)
        if (result === 'refused') {
          reportRest(current)
        }
      }
    })
    return result
  }
  try {
    let result = await attempt()
    for (const wait of RETRY_DELAYS_MS) {
      if (result !== 'contended' || signal.aborted) {
        return
      }
      await delay(wait, undefined, { signal, ref: false })
      result = await attempt()
    }
    if (result === 'contended' && !signal.aborted) {
      console.warn(
        '[orchestration] database remained locked while settling a failed worker turn',
        id
      )
    }
  } catch (error) {
    if (!signal.aborted) {
      throw error
    }
  } finally {
    pending.delete(id)
    if (pending.size === 0 && recovering.get(db) === recovery) {
      cancelChatWorkerTurnRecovery(db)
    }
  }
}
