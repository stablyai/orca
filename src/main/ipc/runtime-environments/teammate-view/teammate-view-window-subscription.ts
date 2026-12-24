// A window's stream on a view, as the window's other environment streams are kept: the preload's
// subscription events, its unsubscribe and binary sends, and the window's own lifetime.
import type { DocumentDeliveryEndpoint } from '../../../../shared/backend/document-delivery-endpoint'
import type {
  RetainedRemoteRuntimeSubscription,
  RuntimeEnvironmentSubscribeArgs
} from '../subscriptions/runtime-environment-subscription-setup'
import { openTeammateViewStream, refusal } from './teammate-view-channel'

/** A window's stream on a view (`isTeammateViewSelector`). Speaks the environment
 *  subscription events the preload reads, and is kept with the window's other streams so their
 *  unsubscribe and binary sends reach it. */
export function openTeammateViewSubscription(
  document: DocumentDeliveryEndpoint,
  args: RuntimeEnvironmentSubscribeArgs & { subscriptionId: string },
  fromWindow: boolean,
  retained: Map<string, RetainedRemoteRuntimeSubscription>
): { subscriptionId: string; requestId: string } {
  const { subscriptionId } = args
  if (retained.has(subscriptionId)) {
    throw new Error('Runtime environment subscription id already exists')
  }
  const requestId = `teammate-view:${subscriptionId}`
  const send = (payload: Record<string, unknown>): void => {
    if (!document.isGone()) {
      document.send('runtimeEnvironments:subscriptionEvent', { subscriptionId, ...payload })
    }
  }
  const lifetime = document.watchRetirement()
  let entry: RetainedRemoteRuntimeSubscription | null = null
  let ended = false
  const forget = (): void => {
    ended = true
    lifetime.dispose()
    if (entry && retained.get(subscriptionId) === entry) {
      retained.delete(subscriptionId)
    }
  }
  const stream = openTeammateViewStream(
    args.selector,
    fromWindow,
    { id: requestId, method: args.method, params: args.params },
    {
      response: (response) => send({ type: 'response', response }),
      binary: (bytes) => send({ type: 'binary', bytes }),
      ended: () => {
        forget()
        send({ type: 'close' })
      }
    }
  )
  if (!stream) {
    lifetime.dispose()
    send({ type: 'response', response: refusal(requestId) })
    send({ type: 'close' })
    return { subscriptionId, requestId }
  }
  const close = (): void => {
    stream.close()
    forget()
  }
  entry = {
    requestId,
    setupController: new AbortController(),
    environmentId: args.selector,
    method: args.method,
    ownerWebContentsId: document.hostId,
    disposeRendererLifetime: () => lifetime.dispose(),
    notifyClosed: () => {
      close()
      send({ type: 'close' })
    },
    sendBinary: stream.sendBinary,
    close
  }
  // A stream that already ended has nothing to keep.
  if (!ended) {
    retained.set(subscriptionId, entry)
    lifetime.signal.addEventListener('abort', close, { once: true })
  }
  return { subscriptionId, requestId }
}
