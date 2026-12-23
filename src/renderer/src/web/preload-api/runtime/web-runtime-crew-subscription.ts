import type { WebRuntimeTransportSubscriptionHandle } from '../../runtime/client/web-runtime-subscription-contract'
import type { PreloadApi } from '../../../../../preload/api-types'

export type WebRuntimeSubscriptionRegistration = {
  controller: AbortController
  handle?: WebRuntimeTransportSubscriptionHandle
}

export function createWebRuntimeSubscriptionApiControl(
  registrations: Map<string, WebRuntimeSubscriptionRegistration>
): Pick<PreloadApi['runtimeEnvironments'], 'cancelSubscription'> {
  return {
    cancelSubscription: async ({ subscriptionId }) => {
      const record = registrations.get(subscriptionId)
      record?.controller.abort()
      record?.handle?.unsubscribe()
    }
  }
}
