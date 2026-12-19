import {
  WorkerApprovalsSubscribeParams,
  WorkerApprovalsUnsubscribeParams
} from '../../../../../shared/orchestration/orchestration-crew'
import { subscribeOrchestrationWorkerApprovals } from '../../../orchestration/crew/runtime-crew-read-model'
import type { RpcContext } from '../../core'
import {
  defineOrchestrationMethod,
  defineOrchestrationStreamingMethod
} from './access/orchestration-method-access'

let sequence = 0
async function streamWorkerApprovals(
  party: string,
  { runtime, signal, connectionId, requestId }: RpcContext,
  emit: (frame: unknown) => void
): Promise<void> {
  if (signal?.aborted) {
    return
  }
  // Register before awaits so an unsubscribe arriving during setup cancels before subscribing.
  const key = `worker-approvals:${connectionId ?? 'local'}:${++sequence}`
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
        try {
          emit({ type: 'end' })
        } catch (error) {
          console.warn('[orchestration] sending approval stream end failed', error)
        }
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
  await new Promise<void>((resolve, reject) => {
    finish = resolve
    const fail = (error: unknown) => {
      // Cleanup can resolve synchronously. Settle the failure first and skip the end frame.
      reject(error)
      endOnRelease = false
      release()
    }
    try {
      stop = subscribeOrchestrationWorkerApprovals(runtime, party, (frame) => {
        if (released) {
          return
        }
        try {
          emit(frame)
        } catch (error) {
          fail(error)
        }
      })
    } catch (error) {
      fail(error)
      return
    }
    // An initial frame can close the stream before the observer returns its disposer.
    if (released) {
      stop()
    }
  })
}

export const ORCHESTRATION_CREW_METHODS = [
  defineOrchestrationStreamingMethod({
    name: 'orchestration.workerApprovalsSubscribe',
    access: { kind: 'localOnly', targets: { party: 'party' } },
    permission: 'workspace',
    share: 'not-shared',
    params: WorkerApprovalsSubscribeParams,
    handler: ({ party }, context, emit) => streamWorkerApprovals(party, context, emit)
  }),
  defineOrchestrationMethod({
    name: 'orchestration.workerApprovalsUnsubscribe',
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    params: WorkerApprovalsUnsubscribeParams,
    handler: ({ subscriptionId }, { runtime, connectionId }) => {
      runtime.releaseSubscriptionByRequest(connectionId, subscriptionId)
      return { unsubscribed: true }
    }
  })
]
