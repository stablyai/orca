import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { RpcContext } from '../../../rpc/core'
import {
  checkedWorkerOrigin,
  type LinkedBotItem
} from '../../../rpc/methods/bots-items-worker-origin'
import { noteTerminalFallbackOnItem } from '../../../rpc/methods/orchestration/worker/start/worker-chat-lineage'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow } from '../../db/orchestration-records'
import { getRemoteDispatch } from '../../db/remote-owned/remote-dispatch-records'
import { markRemotePlacementNeverSent } from '../../db/remote-owned/remote-placement-hold'
import { recordRemoteStart, releaseRemotePlacement } from '../../db/remote-owned/remote-placements'
import { OrchestrationError } from '../../orchestration-error'
import { errorData, failedBeforeSending, serverNeverAnswered } from './remote-owned-answers'

export type RemoteItemOrigin = {
  checked?: { origin: string; itemUid: string; linkedItem: LinkedBotItem }
  originRef: string | null
}

/** Validates `--item` before touching a paired server, or inherits `origin_ref` on retry. */
export async function resolveRemoteItemOrigin(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  params: { origin?: string; retryOf?: string },
  orchestrationCaller: RpcContext['orchestrationCaller'],
  attemptHere: DispatchContextRow | undefined
): Promise<RemoteItemOrigin> {
  const checked =
    params.origin !== undefined
      ? await checkedWorkerOrigin(params.origin, { runtime, orchestrationCaller })
      : undefined
  const originRef =
    checked?.origin ??
    attemptHere?.origin_ref ??
    (params.retryOf ? getRemoteDispatch(db, params.retryOf)?.origin_ref : undefined) ??
    null
  return { checked, originRef }
}

/** Records a terminal fallback note on the linked item when a chat-lineage remote start used a terminal. */
export function noteRemoteItemTerminalFallback(
  runtime: OrcaRuntimeService,
  item: RemoteItemOrigin,
  chatLineage: boolean | undefined,
  terminal: string | undefined,
  receipt: unknown
): void {
  if (item.checked?.itemUid && chatLineage) {
    void noteTerminalFallbackOnItem(
      runtime,
      { itemUid: item.checked.itemUid, chatLineage: true, terminal },
      receipt
    ).catch((error) => console.warn('[orchestration] item fallback note failed', error))
  }
}

/** What a start's failure says about its reservation: adopt the Dispatch it names, keep it for the server's queue to answer, or free it. */
export function settleUnansweredStart(
  runtime: OrcaRuntimeService,
  conversationId: string,
  taskId: string,
  key: string,
  error: unknown,
  createdByStart: boolean,
  nothingSent: boolean,
  sendAttempt: number
): void {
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
}
