import { serverSubscriptionControls } from '../runtime/environments/subscriptions/server-subscription-controls'
import type { BackendDocumentDirect } from './backend-document-peers'
import type { BackendDocumentSenderLifecycle } from './backend-document-sender-lifecycle'
import { BackendDocumentDelivery, serverStreamEndpoint } from './backend-document-delivery'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  openServerSubscription,
  serverSubscriptionDependencies
} from '../ipc/runtime-environments/server-subscriptions'

function hasSubscriptionId(args: unknown): args is { subscriptionId: string } {
  return (
    !!args &&
    typeof args === 'object' &&
    'subscriptionId' in args &&
    typeof args.subscriptionId === 'string' &&
    args.subscriptionId.length > 0
  )
}

export function withServerStreams(
  direct: Required<BackendDocumentDirect>,
  pages: BackendDocumentSenderLifecycle,
  runtime: OrcaRuntimeService,
  store: Store
): Required<BackendDocumentDirect> {
  const deps = serverSubscriptionDependencies(store, (id) =>
    runtime.parts.layout.remoteServerLayouts.isPureClientOrFrozen(id)
  )
  const controls = serverSubscriptionControls(deps)
  return {
    ...direct,
    onAdmit(binding, send) {
      const delivery =
        process.parentPort && binding.trust === 'full'
          ? new BackendDocumentDelivery(send)
          : undefined
      if (pages.admit(binding, delivery)) {
        direct.onAdmit(binding, delivery?.send ?? send)
      }
    },
    onRetire(binding, reason) {
      direct.onRetire(binding, reason)
      pages.retire(binding)
    },
    onStream(binding, frame) {
      if (frame.t === 'receipt') {
        pages.delivery(binding)?.confirm(frame.p)
      } else if (frame.t === 'server') {
        const delivery = pages.delivery(binding)
        const args = frame.p
        if (!delivery || !hasSubscriptionId(args)) {
          return
        }
        if (frame.c === 'runtimeEnvironments:unsubscribe') {
          controls.unsubscribe(delivery.hostId, args.subscriptionId)
        } else {
          controls.sendBinaryToOwnedSubscription(delivery.hostId, args)
        }
      } else {
        direct.onStream(binding, frame)
      }
    },
    async invoke(binding, method, args, signal) {
      if (!method.startsWith('runtimeEnvironments:')) {
        return direct.invoke(binding, method, args, signal)
      }
      const delivery = pages.delivery(binding)
      if (!delivery || signal.aborted || !hasSubscriptionId(args)) {
        throw new Error('Server stream is unavailable.')
      }
      if (method === 'runtimeEnvironments:sendSubscriptionBinary') {
        return controls.sendBinaryToOwnedSubscription(delivery.hostId, args)
      }
      if (
        !('selector' in args) ||
        typeof args.selector !== 'string' ||
        !('method' in args) ||
        typeof args.method !== 'string'
      ) {
        throw new Error('Invalid server subscription.')
      }
      const document = serverStreamEndpoint(delivery, args.subscriptionId)
      return openServerSubscription(
        deps,
        document,
        {
          ...args,
          subscriptionId: args.subscriptionId,
          selector: args.selector,
          method: args.method
        },
        () => binding.trust === 'full' && pages.delivery(binding) === delivery
      )
    }
  }
}
