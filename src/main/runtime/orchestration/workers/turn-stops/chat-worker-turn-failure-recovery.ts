import { setTimeout as delay } from 'node:timers/promises'
import type { StructuredAgentSessionRequestFailure } from '../../../../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { workerTurnRecoveryPage } from '../../../../native-chat/agent-session-wire/observations/structured-agent-session-worker-turns'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { clearedInto } from '../../addressing/session-lineage/structured-session-lineage'
import { isHostShuttingDown } from '../../../../startup/quit/host-shutdown-state'
import { isSqliteStorageFailure } from '../../../../sqlite/sqlite-read-failure'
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
const MAX_RETRY_DELAY_INDEX = RETRY_DELAYS_MS.length - 1

function isRetryable(result: TurnFailureSettlement | undefined): boolean {
  return result === 'contended' || result === 'unavailable'
}
type Recovery = {
  pending: Set<string>
  lifetime: AbortController
  stopWatching: () => void
  busyUntil: number
  retry: number
}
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
  request: StructuredAgentSessionRequestFailure,
  target: WorkerTurnStopDispatch,
  failure: WorkerTurnFailure,
  deps: WorkerTurnStopReportDeps,
  currentTarget: () => WorkerTurnStopDispatch | undefined,
  reportRest: (target: WorkerTurnStopDispatch) => void
): Promise<void> {
  const { sessionId, turn } = request
  const dispatchId = workerTurnStopDispatchId(target)
  const id = turnFailureReportId(dispatchId, failure.turnKey)
  let recovery = recovering.get(db)
  if (!turn || turn.superseded.aborted || recovery?.pending.has(id)) {
    return
  }
  if (!recovery) {
    recovery = {
      pending: new Set(),
      lifetime: new AbortController(),
      stopWatching: db.onClose(() => cancelChatWorkerTurnRecovery(db)),
      busyUntil: 0,
      retry: 0
    }
    recovering.set(db, recovery)
  }
  const owner = recovery
  const { lifetime, pending } = owner
  pending.add(id)
  const signal = AbortSignal.any([turn.superseded, lifetime.signal])
  let recorded = request.recovery?.id === id
  const attempt = async (): Promise<TurnFailureSettlement | undefined> => {
    let result: TurnFailureSettlement | undefined
    let saving: Promise<boolean> | undefined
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
        if (performance.now() < owner.busyUntil) {
          result = 'contended'
        } else {
          result = settleFailedWorkerTurn(db, current, failure, deps)
          if (isRetryable(result)) {
            // A failing disk is not a lock: probe it at the longest interval.
            if (result === 'unavailable') {
              owner.retry = MAX_RETRY_DELAY_INDEX
            }
            owner.busyUntil = performance.now() + RETRY_DELAYS_MS[owner.retry]
            owner.retry = Math.min(owner.retry + 1, MAX_RETRY_DELAY_INDEX)
          } else {
            owner.busyUntil = 0
            owner.retry = 0
          }
        }
        if (isRetryable(result) && !recorded) {
          // Admit this before leaving the chat's lane so journal shutdown drains the save.
          saving = turn.writeRecovery({
            save: {
              id,
              sessionId,
              epoch: turn.epoch,
              turnId: request.id,
              dispatchId,
              target: target.kind,
              text: failure.requestError.text,
              detail: failure.requestError.detail
            }
          })
        }
        if (result === 'refused') {
          reportRest(current)
        }
      }
    })
    if (saving) {
      try {
        recorded = await saving
      } catch (error) {
        if (!isSqliteStorageFailure(error)) {
          throw error
        }
        return 'contended'
      }
      if (!recorded) {
        return undefined
      }
    }
    return result
  }
  try {
    let result = await attempt()
    while (isRetryable(result) && !signal.aborted && !isHostShuttingDown()) {
      await delay(Math.max(250, Math.ceil(owner.busyUntil - performance.now())), undefined, {
        signal,
        ref: false
      })
      if (isHostShuttingDown()) {
        return
      }
      result = await attempt()
    }
    if (recorded && !signal.aborted && !isHostShuttingDown() && result !== 'failed') {
      await turn.writeRecovery({ remove: id })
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

/** Open only chats with stored failures. The journal's open transaction revalidates each debt. */
export async function restoreChatWorkerTurnRecoveries(
  host: StructuredAgentSessionHost
): Promise<void> {
  let after = ''
  for (;;) {
    if (isHostShuttingDown() || host.deps.journalDatabase.isClosed) {
      return
    }
    const page = await workerTurnRecoveryPage(host.deps.journalDatabase, after)
    if (page.length === 0) {
      return
    }
    after = page.at(-1)!.id
    for (const sessionId of new Set(page.map((record) => record.sessionId))) {
      await host
        .revealSession(sessionId)
        .catch((error: unknown) =>
          console.warn('[orchestration] reopening a failed chat worker', sessionId, error)
        )
    }
  }
}
