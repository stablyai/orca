import {
  WorkerApprovalsSubscribeParams,
  WorkerApprovalsUnsubscribeParams
} from '../../../../../shared/orchestration/orchestration-crew'
import { subscribeOrchestrationWorkerApprovals } from '../../../orchestration/crew/runtime-crew-read-model'
import { HotelMailTrafficSubscribeParams } from '../../../../../shared/orchestration/hotel/hotel-mail-traffic'
import { subscribeHotelMailTraffic } from '../../../orchestration/hotel/hotel-mail-traffic-stream'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import { isPersonCaller } from './access/worker-approval-access'
import type { RpcContext } from '../../core'
import {
  defineOrchestrationMethod,
  defineOrchestrationStreamingMethod
} from './access/orchestration-method-access'

let sequence = 0
/** Run a stream until its client leaves; `start` returns the stream's stop. */
async function streamUntilClosed(
  kind: string,
  { runtime, signal, connectionId, requestId }: RpcContext,
  emitEnd: () => void,
  start: () => () => void
): Promise<void> {
  if (signal?.aborted) {
    return
  }
  // Register before awaits so an unsubscribe arriving during setup cancels before `start()` runs.
  const key = `${kind}:${connectionId ?? 'local'}:${++sequence}`
  let released = false
  let stop: (() => void) | null = null
  let finish: (() => void) | null = null
  let endOnRelease = true
  const release = () => runtime.cleanupSubscription(key)
  runtime.registerSubscriptionCleanup(
    key,
    () => {
      if (released) {
        return
      }
      released = true
      stop?.()
      stop = null
      signal?.removeEventListener('abort', release)
      if (endOnRelease) {
        emitEnd()
      }
      finish?.()
    },
    connectionId,
    // Lets a client on a shared socket end this one stream by its request id.
    requestId
  )
  signal?.addEventListener('abort', release, { once: true })
  if (signal?.aborted) {
    release()
    return
  }
  try {
    await runtime.openAgentSessionRecordStore()
  } catch (error) {
    if (released) {
      return
    }
    endOnRelease = false
    release()
    throw error
  }
  if (released || signal?.aborted) {
    release()
    return
  }
  await new Promise<void>((resolve) => {
    finish = resolve
    try {
      stop = start()
    } catch (error) {
      endOnRelease = false
      release()
      throw error
    }
    if (released || signal?.aborted) {
      release()
    }
  })
}

/** Every mailbox's new mail, for a person's Orca window; agents, the CLI and peers keep their scoped
 *  reads. The authority is the host's `workspace` grant, which a paired client holds by pairing and
 *  which already runs commands as this host's user (rpc-method-permission.ts). isPersonCaller only
 *  keeps that stream out of agent and forwarded calls; it is not a boundary against a paired client. */
export function hotelMailTrafficAccess({
  ctx
}: {
  ctx: Parameters<typeof isPersonCaller>[0]
}): void {
  if (!isPersonCaller(ctx)) {
    throw new OrchestrationError('owner_required', 'Only an Orca window can watch all mail.')
  }
}

export const ORCHESTRATION_CREW_METHODS = [
  defineOrchestrationStreamingMethod({
    name: 'orchestration.workerApprovalsSubscribe',
    access: { kind: 'localOnly', targets: { party: 'party' } },
    permission: 'workspace',
    params: WorkerApprovalsSubscribeParams,
    handler: ({ party }, context, emit) =>
      streamUntilClosed(
        'worker-approvals',
        context,
        () => emit({ type: 'end' }),
        () => subscribeOrchestrationWorkerApprovals(context.runtime, party, emit)
      )
  }),
  defineOrchestrationStreamingMethod({
    name: 'orchestration.mailTrafficSubscribe',
    access: {
      kind: 'localOnly',
      targets: {},
      rule: hotelMailTrafficAccess
    },
    permission: 'workspace',
    params: HotelMailTrafficSubscribeParams,
    handler: (_params, context, emit) =>
      streamUntilClosed(
        'hotel-mail',
        context,
        () => emit({ type: 'end' }),
        () => {
          const host = context.runtime.getCrewReadModelHost()
          return subscribeHotelMailTraffic(
            {
              getOrchestrationDb: host.getOrchestrationDb,
              orchestrationDbChanges: host.orchestrationDbChanges,
              getTerminalPaneKey: (handle) => context.runtime.getTerminalPaneKey(handle),
              getTerminalHandleForPaneKey: (paneKey) =>
                context.runtime.getTerminalHandleForPaneKey(paneKey)
            },
            emit
          )
        }
      )
  }),
  defineOrchestrationMethod({
    name: 'orchestration.workerApprovalsUnsubscribe',
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    params: WorkerApprovalsUnsubscribeParams,
    handler: ({ subscriptionId }, { runtime, connectionId }) => {
      runtime.releaseSubscriptionByRequest(connectionId, subscriptionId)
      return { unsubscribed: true }
    }
  })
]
