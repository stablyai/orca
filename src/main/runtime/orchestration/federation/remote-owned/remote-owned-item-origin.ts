import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { RpcContext } from '../../../rpc/core'
import {
  checkedWorkerOrigin,
  type LinkedBotItem
} from '../../../rpc/methods/bots/items/worker-origin'
import { noteTerminalFallbackOnItem } from '../../../rpc/methods/orchestration/worker/start/worker-chat-lineage'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow } from '../../db/orchestration-records'

export type RemoteItemOrigin = {
  checked?: { origin: string; itemUid: string; linkedItem: LinkedBotItem }
  originRef: string | null
  requiresReplay: boolean
}

/** Validates `--item` before touching a paired server, or inherits `origin_ref` on retry. */
export async function resolveRemoteItemOrigin(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  params: { origin?: string; retryOf?: string },
  orchestrationCaller: RpcContext['orchestrationCaller'],
  attemptHere: DispatchContextRow | undefined,
  replay?: Parameters<OrchestrationDb['dispatches']['reservedRemoteOrigin']>
): Promise<RemoteItemOrigin> {
  const reserved =
    params.origin !== undefined && replay
      ? db.dispatches.reservedRemoteOrigin(...replay)
      : undefined
  const checked =
    params.origin !== undefined
      ? await checkedWorkerOrigin(
          params.origin,
          { runtime, orchestrationCaller },
          undefined,
          reserved
        )
      : undefined
  const originRef =
    checked?.origin ??
    attemptHere?.origin_ref ??
    (params.retryOf ? db.dispatches.remoteDispatch(params.retryOf)?.origin_ref : undefined) ??
    null
  return {
    checked,
    originRef,
    requiresReplay: reserved !== undefined && reserved === checked?.origin
  }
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
