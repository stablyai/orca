import type { BotBudgetRemoteSource } from '#shared/bots/bot-budget-remote-source'
import type { OrcaRuntimeService } from './orca-runtime'
import type { OrchestrationDb } from './orchestration/db/orchestration-db'
import { orchestrationReader } from './orchestration/db/reader-worker/orchestration-reader-client'
import type { BotBudgetRemoteAttempt } from './orchestration/db/remote-owned/bot-budget-work-reads'

/** Closes the budget source of the finished start that `next` replaces, at the time it is replaced. */
export async function settleReplacedBotBudgetRemoteStart(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  next: BotBudgetRemoteSource
): Promise<void> {
  const now = Date.now()
  try {
    const ended = await orchestrationReader().read(db, 'endedBotBudgetRemoteStart', next)
    if (ended) {
      const store = await runtime.openAgentSessionRecordStore()
      await store.botBudgets.endUnavailable({
        sourceId: ended.sourceId,
        now,
        throughIncarnation: ended.endedThrough
      })
    }
  } catch (error) {
    // The next budget read settles it from the saved proof; the start itself does not depend on it.
    console.warn('[bots] budget settlement of a replaced remote start will retry', error)
  }
}

/** Applies what is proven about one remote start: its refused sends never ran, its ended worker is over. */
export async function settleBotBudgetRemoteAttempt(
  runtime: OrcaRuntimeService,
  botId: string,
  { sourceId, refusedSends, endedThrough }: BotBudgetRemoteAttempt
): Promise<void> {
  const { botBudgets } = await runtime.openAgentSessionRecordStore()
  for (const { sendAttempt, refusedAt } of refusedSends) {
    await botBudgets.markUnavailable({
      botId,
      sourceId,
      incarnation: String(sendAttempt),
      now: refusedAt,
      active: false,
      neverStarted: true
    })
  }
  if (endedThrough !== null) {
    await botBudgets.endUnavailable({
      sourceId,
      now: Date.now(),
      throughIncarnation: endedThrough
    })
  }
}

export function botBudgetDispatchWorkEnded(db: OrchestrationDb, dispatchId: string): boolean {
  const dispatch = db.dispatches.getDispatchContextById(dispatchId)
  const worker = db.workerDispatches.getWorkerDispatch(dispatchId)
  return Boolean(
    dispatch &&
    ((dispatch.termination_reason !== null && dispatch.termination_reason !== 'unknown') ||
      worker?.state === 'stopped')
  )
}
