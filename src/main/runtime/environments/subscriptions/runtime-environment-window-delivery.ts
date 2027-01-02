import type { DocumentDeliveryEndpoint } from '#shared/backend/document-delivery-endpoint'
import type { subscribeRuntimeEnvironment } from '../requests/runtime-environment-transport-routing'
import { scopeSharedHostWindowResponse } from '../shared-host-folder-scope'
import { receiptFeed } from '../status/receipt-feed'
import type {
  RuntimeEnvironmentSubscribeArgs,
  RuntimeEnvironmentSubscriptionHandlerDependencies
} from './runtime-environment-subscription-setup'
import type { registerDocumentClientEventsStream } from './shared-runtime-client-events'

type Dependencies = RuntimeEnvironmentSubscriptionHandlerDependencies
type HostEvent = Parameters<Parameters<typeof subscribeRuntimeEnvironment>[5]['onEvent']>[0]

export type WindowStream = {
  document: DocumentDeliveryEndpoint
  subscriptionId: string
  environmentId: string
  args: RuntimeEnvironmentSubscribeArgs
  associationObserver?: ReturnType<NonNullable<Dependencies['createAssociationObserver']>>
  sharedClientEvents?: ReturnType<typeof registerDocumentClientEventsStream>
  /** Left out for a relayed host: its frames would be filed under its paired machine. */
  recordLayoutFrame?: Dependencies['recordLayoutFrame']
}

/** Sends one host event to the window, then shows main's own observers the raw response. */
export function deliverToWindow(stream: WindowStream, payload: HostEvent): void {
  const { document, subscriptionId, environmentId, args, sharedClientEvents } = stream
  if (payload.type !== 'response') {
    document.send('runtimeEnvironments:subscriptionEvent', { subscriptionId, ...payload })
    return
  }
  const { response } = payload
  const windowResponse = scopeSharedHostWindowResponse(args.selector, args.method, response)
  if (sharedClientEvents && response.ok && isAgentCliUpdateFinished(response.result)) {
    receiptFeed.finished?.(environmentId)
  }
  document.send('runtimeEnvironments:subscriptionEvent', {
    subscriptionId,
    ...payload,
    response: windowResponse
  })
  if (response.ok) {
    try {
      stream.associationObserver?.observe(response.result)
    } catch (error) {
      console.warn('[ai-vault] association observation failed', error)
    }
  }
  // After the send, so recording never delays or changes what the window gets.
  sharedClientEvents?.onResponse(response)
  stream.recordLayoutFrame?.(environmentId, args.method, response)
}

function isAgentCliUpdateFinished(event: unknown): boolean {
  return (
    typeof event === 'object' &&
    event !== null &&
    'type' in event &&
    event.type === 'agentCliUpdateFinished'
  )
}
