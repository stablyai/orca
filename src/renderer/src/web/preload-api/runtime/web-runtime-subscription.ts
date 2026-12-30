import { RuntimeConnectionChangedBeforeSendError } from '../../../runtime/rpc/calls/runtime-rpc-result'
import { RUNTIME_CONNECTION_CHANGED_MESSAGE } from '../../runtime/client/web-runtime-request-registry'
import type { PreloadApi } from '../../../../../preload/api-types'
import { enqueueRuntimeSubscription } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-subscription-queue'
import { isTimedPRRead } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-call-queue'
import type { WebRuntimeSubscriptionRegistration } from './web-runtime-crew-subscription'
import {
  assertEnvironmentPairing,
  pinnedWebSubscriptionOptions
} from '../../runtime/client/web-runtime-calls'
import {
  RELAYED_STREAM_BINARY_CHANNEL,
  relayedHostRuntimeMatches,
  relayedRequestRefusal,
  relayedRequestRoute,
  relayedStreamBinaryFrame,
  relayedStreamCallbacks,
  resolveWebRuntimeRoute
} from '../../runtime/client/web-relayed-hosts'
import {
  getClientForEnvironment,
  manuallyDisconnectedEnvironmentIds,
  manuallyDisconnectedResponse,
  runtimeCallQueuePool,
  updateEnvironmentFromResponse
} from '../../runtime/client/web-runtime-session'

export function createWebRuntimeEnvironmentSubscriber(
  pendingSubscriptions: Map<string, WebRuntimeSubscriptionRegistration>
): PreloadApi['runtimeEnvironments']['subscribe'] {
  return async (
    {
      selector,
      method,
      params,
      timeoutMs,
      subscriptionId,
      expectedEnvironmentPairingRevision,
      expectedEnvironmentRuntimeId
    },
    callbacks
  ) => {
    const route = resolveWebRuntimeRoute(selector)
    const { environment, relayed } = route
    assertEnvironmentPairing(selector, expectedEnvironmentPairingRevision)
    const client = getClientForEnvironment(environment)
    const controller = new AbortController()
    if (subscriptionId) {
      if (pendingSubscriptions.has(subscriptionId)) {
        throw new Error('Subscription id already exists')
      }
      pendingSubscriptions.set(subscriptionId, { controller })
    }
    let subscription
    try {
      subscription = await enqueueRuntimeSubscription(
        runtimeCallQueuePool,
        relayed ? selector : environment.id,
        method,
        params,
        (complete) => {
          assertEnvironmentPairing(selector, expectedEnvironmentPairingRevision)
          if (manuallyDisconnectedEnvironmentIds.has(environment.id)) {
            throw new Error('runtime_manually_disconnected')
          }
          const refusal = relayedRequestRefusal(route, method)
          if (refusal) {
            throw new Error(refusal.error.message)
          }
          if (
            relayed &&
            expectedEnvironmentRuntimeId !== undefined &&
            !relayedHostRuntimeMatches(relayed, expectedEnvironmentRuntimeId)
          ) {
            throw new RuntimeConnectionChangedBeforeSendError(RUNTIME_CONNECTION_CHANGED_MESSAGE)
          }
          return client.subscribe(
            method,
            params,
            {
              ...(relayed ? relayedStreamCallbacks(callbacks) : callbacks),
              onError: (error) => {
                complete()
                callbacks.onError?.(error)
              },
              onClose: () => {
                complete()
                callbacks.onClose?.()
              },
              onResponse: (response) => {
                complete()
                try {
                  assertEnvironmentPairing(selector, expectedEnvironmentPairingRevision)
                } catch (error) {
                  callbacks.onError?.({
                    code: 'runtime_environment_changed',
                    message: String(error)
                  })
                  callbacks.onClose?.()
                  controller.abort()
                  return
                }
                const result = manuallyDisconnectedEnvironmentIds.has(environment.id)
                  ? manuallyDisconnectedResponse(environment)
                  : response
                if (!relayed) {
                  updateEnvironmentFromResponse(environment, result)
                }
                callbacks.onResponse(result)
              }
            },
            {
              timeoutMs,
              signal: controller.signal,
              ...(relayed
                ? {
                    route: {
                      ...relayedRequestRoute(relayed),
                      ...(callbacks.onBinary
                        ? { binaryChannel: RELAYED_STREAM_BINARY_CHANNEL }
                        : {})
                    }
                  }
                : pinnedWebSubscriptionOptions(
                    selector,
                    expectedEnvironmentPairingRevision,
                    expectedEnvironmentRuntimeId
                  ))
            }
          )
        },
        (handle) => handle.unsubscribe(),
        controller.signal
      )
    } finally {
      if (subscriptionId && pendingSubscriptions.get(subscriptionId)?.controller === controller) {
        pendingSubscriptions.delete(subscriptionId)
      }
    }
    if (manuallyDisconnectedEnvironmentIds.has(environment.id)) {
      subscription.unsubscribe()
      throw new Error('runtime_manually_disconnected')
    }
    const { sendBinary } = subscription
    const handle =
      relayed && callbacks.onBinary
        ? {
            ...subscription,
            sendBinary: (bytes: Uint8Array<ArrayBufferLike>) =>
              sendBinary(relayedStreamBinaryFrame(bytes))
          }
        : subscription
    return isTimedPRRead(method, params)
      ? { ...handle, unsubscribe: () => controller.abort() }
      : handle
  }
}
