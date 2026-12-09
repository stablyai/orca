import type { OrcaRuntimeService } from '../../../orca-runtime'
import { OrchestrationError } from '../../orchestration-error'
import { recordRemoteStart, releaseRemotePlacement } from '../../db/remote-owned/remote-placements'
import { markRemotePlacementNeverSent } from '../../db/remote-owned/remote-placement-hold'
import { errorData, serverNeverAnswered, failedBeforeSending } from './remote-owned-answers'

/** What a start's failure says about its reservation: adopt the Dispatch it names, keep it for the server's queue to answer, or free it. */
export async function settleUnansweredStart(
  runtime: OrcaRuntimeService,
  conversationId: string,
  taskId: string,
  key: string,
  error: unknown,
  createdByStart: boolean,
  nothingSent: boolean,
  sendAttempt: number
): Promise<void> {
  const db = runtime.getOrchestrationDb()
  const data = errorData(error)
  const named = typeof data?.dispatchId === 'string' ? data.dispatchId : undefined
  const outcomeUnknown =
    (error instanceof OrchestrationError && error.code === 'operation_unknown') ||
    (serverNeverAnswered(error) && data?.effectsApplied !== false)
  if (named) {
    recordRemoteStart(db, { conversationId, taskId, dispatchId: named, requestKey: key })
  } else if (!outcomeUnknown) {
    releaseRemotePlacement(db, taskId, key, { createdByStart })
  } else if (nothingSent && failedBeforeSending(error)) {
    markRemotePlacementNeverSent(db, taskId, key, sendAttempt)
  }
  if (!named && (!outcomeUnknown || (nothingSent && failedBeforeSending(error)))) {
    const store = await runtime.openAgentSessionRecordStore()
    await store.botBudgets.endUnavailable({
      sourceId: `remote-task:${taskId}:${key}`,
      now: Date.now()
    })
  }
}
