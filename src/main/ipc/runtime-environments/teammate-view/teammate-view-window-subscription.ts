// A window's stream on a view, as the window's other environment streams are kept: the preload's
// subscription events, its unsubscribe and binary sends, and the window's own lifetime.
import type { DocumentDeliveryEndpoint } from '../../../../shared/backend/document-delivery-endpoint'
import type {
  RetainedRemoteRuntimeSubscription,
  RuntimeEnvironmentSubscribeArgs
} from '../subscriptions/runtime-environment-subscription-setup'
import { openTeammateViewStream, refusal } from './teammate-view-channel'
import { RemoteRuntimeClientError } from '../../../../shared/remote-runtime/remote-runtime-client-error'
import { RuntimeEnvironmentStoreError } from '../../../../shared/remote-runtime/host-store/runtime-environment-store-records'
import { isRuntimeEnvironmentManuallyDisconnected } from '../connectivity/runtime-environment-manual-disconnect'
import { isTeammateViewOwner } from '../../../../shared/workspace/identity/teammate-view-owner-name'

type ViewSubscribeArgs = RuntimeEnvironmentSubscribeArgs & { subscriptionId: string }

function refuseSubscription(
  document: DocumentDeliveryEndpoint,
  subscriptionId: string
): { subscriptionId: string; requestId: string } {
  const requestId = `teammate-view:${subscriptionId}`
  if (!document.isGone()) {
    for (const payload of [{ type: 'response', response: refusal(requestId) }, { type: 'close' }]) {
      document.send('runtimeEnvironments:subscriptionEvent', { subscriptionId, ...payload })
    }
  }
  return { subscriptionId, requestId }
}

/** A failed stream on a view another host answers: refused as one answered here is when that server
 *  was removed, was disconnected by the user or refuses this device, so the window leaves the view
 *  instead of retrying it. */
export function refuseEndedTeammateView(
  document: DocumentDeliveryEndpoint,
  { selector, subscriptionId }: ViewSubscribeArgs,
  error: unknown
): { subscriptionId: string; requestId: string } {
  const accessEnded =
    isRuntimeEnvironmentManuallyDisconnected(selector) ||
    (error instanceof RuntimeEnvironmentStoreError
      ? error.code === 'invalid_argument'
      : error instanceof RemoteRuntimeClientError && error.code === 'unauthorized')
  if (!isTeammateViewOwner(selector) || !accessEnded) {
    throw error
  }
  return refuseSubscription(document, subscriptionId)
}

/** A window's stream on a view (`isTeammateViewSelector`). Speaks the environment
 *  subscription events the preload reads, and is kept with the window's other streams so their
 *  unsubscribe and binary sends reach it. */
export function openTeammateViewSubscription(
  document: DocumentDeliveryEndpoint,
  args: ViewSubscribeArgs,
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
    return refuseSubscription(document, subscriptionId)
  }
  const close = (): void => {
    stream.close()
    forget()
  }
  entry = {
    requestId,
    setupController: new AbortController(),
    environmentId: args.selector,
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
