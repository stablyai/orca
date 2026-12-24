import { receiptFeed } from '../../settings/receipt-feed'
import {
  assertUniqueSubscriptionId,
  runtimeEnvironmentSubscriptionId,
  resolveSubscriptionEnvironment,
  type RuntimeEnvironmentSubscribeArgs,
  type RuntimeEnvironmentSubscriptionHandlerDependencies,
  assertSubscriptionPairingCurrent,
  type PendingRuntimeSubscription
} from './runtime-environment-subscription-setup'
import type { RemoteRuntimeTransportSubscription } from '../../../../shared/remote-runtime/requests/remote-runtime-subscription-contract'
import type { DocumentDeliveryEndpoint } from '../../../../shared/backend/document-delivery-endpoint'
import { getRuntimeEnvironmentTransportGeneration } from '../connections/runtime-environment-transport-generation'
import { subscribeRuntimeEnvironment } from '../requests/runtime-environment-transport-routing'
import { registerDocumentClientEventsStream } from './shared-runtime-client-events'
import { scopeSharedHostWindowResponse } from '../shared-host-folder-scope'
import {
  parseRelayedWslHostEnvironmentId,
  relayedWslExecutionHost
} from '../../../../shared/remote-runtime/relay/relayed-wsl-host-id'

/** Opens one runtime subscription owned by `document`; it retires with that document. */
export async function subscribeRuntimeEnvironmentForDocument(
  deps: RuntimeEnvironmentSubscriptionHandlerDependencies,
  document: DocumentDeliveryEndpoint,
  args: RuntimeEnvironmentSubscribeArgs
): Promise<{ subscriptionId: string; requestId: string }> {
  const {
    getUserDataPath,
    remoteRuntimeSubscriptions,
    pendingSubscriptions,
    recordLayoutFrame,
    createAssociationObserver
  } = deps
  const subscriptionId = runtimeEnvironmentSubscriptionId(args)
  const setupController = new AbortController()
  const rendererLifetime = document.watchRetirement()
  let closeOperation = (): void => {}
  // Notify close once, latched before send; a dying renderer must not interrupt sibling retirement.
  let closeNotified = false
  const notifyClosed = (): void => {
    if (closeNotified || document.isGone()) {
      return
    }
    closeNotified = true
    try {
      document.send('runtimeEnvironments:subscriptionEvent', { subscriptionId, type: 'close' })
    } catch {
      // The renderer is gone; there is no one left to tell.
    }
  }
  const pending: PendingRuntimeSubscription = {
    ownerWebContentsId: document.hostId,
    environmentId: args.selector,
    method: args.method,
    notifyClosed,
    close: (): void => {
      setupController.abort()
      rendererLifetime.dispose()
      if (pendingSubscriptions.get(subscriptionId) === pending) {
        pendingSubscriptions.delete(subscriptionId)
      }
      closeOperation()
    }
  }
  const abortSetup = (): void => pending.close()
  rendererLifetime.signal.addEventListener('abort', abortSetup, { once: true })
  try {
    assertUniqueSubscriptionId(subscriptionId, remoteRuntimeSubscriptions, pendingSubscriptions)
    pendingSubscriptions.set(subscriptionId, pending)
    // A relayed WSL host streams on its paired machine's transport, naming the host.
    const relayed = parseRelayedWslHostEnvironmentId(args.selector)
    const { environment, pairingRevision } = await resolveSubscriptionEnvironment(
      getUserDataPath(),
      relayed
        ? // The pairing belongs to the machine. The runtime id belongs to the WSL host.
          {
            ...args,
            selector: relayed.pairedEnvironmentId,
            expectedEnvironmentRuntimeId: undefined
          }
        : args
    )
    setupController.signal.throwIfAborted()
    pending.environmentId = environment.id
    const transportGeneration = getRuntimeEnvironmentTransportGeneration(environment.id)
    const transportIsCurrent = (): boolean =>
      getRuntimeEnvironmentTransportGeneration(environment.id) === transportGeneration
    const ownerWebContentsId = document.hostId
    setupController.signal.throwIfAborted()
    if (!document.isCurrent()) {
      throw new Error('The window that started this subscription went away')
    }
    const associationObserver =
      // The paired machine's own streams only: a relayed host's would be filed under the machine.
      args.method === 'agentSession.subscribeStatus' && !relayed
        ? createAssociationObserver?.(
            environment.id,
            JSON.stringify([
              environment.runtimeId,
              environment.pairingRevision ?? environment.createdAt
            ])
          )
        : undefined
    const sharedClientEvents =
      args.method === 'runtime.clientEvents.subscribe' && !relayed
        ? registerDocumentClientEventsStream(environment.id, transportGeneration)
        : undefined
    let rendererGone = document.isGone()
    let subscription: RemoteRuntimeTransportSubscription | null = null
    const disposeRendererLifetime = (): void => {
      sharedClientEvents?.unregister()
      associationObserver?.dispose()
      rendererLifetime.dispose()
      rendererLifetime.signal.removeEventListener('abort', abortSetup)
    }
    const closeSubscription = (): void => {
      rendererGone = true
      setupController.abort()
      if (pendingSubscriptions.get(subscriptionId) === pending) {
        pendingSubscriptions.delete(subscriptionId)
      }
      const retained = remoteRuntimeSubscriptions.get(subscriptionId) ?? null
      if (retained?.setupController === setupController) {
        remoteRuntimeSubscriptions.delete(subscriptionId)
        retained.close()
        return
      }
      disposeRendererLifetime()
      subscription?.close()
    }
    let transportClosed = false
    closeOperation = closeSubscription
    try {
      subscription = await subscribeRuntimeEnvironment(
        getUserDataPath(),
        environment.id,
        args.method,
        args.params,
        args.timeoutMs,
        {
          onOwnSocket: () => {
            pending.ownSocket = true
          },
          onEvent: (payload) => {
            if (
              rendererGone ||
              (pendingSubscriptions.get(subscriptionId) !== pending &&
                remoteRuntimeSubscriptions.get(subscriptionId)?.setupController !== setupController)
            ) {
              return
            }
            if (payload.type === 'close') {
              // Retirement advances generation before close; the old generation still needs its terminal notification.
              notifyClosed()
              return
            }
            if (transportIsCurrent() && !document.isGone()) {
              const windowPayload =
                payload.type === 'response'
                  ? {
                      ...payload,
                      response: scopeSharedHostWindowResponse(
                        args.selector,
                        args.method,
                        payload.response
                      )
                    }
                  : payload
              const result =
                payload.type === 'response' && payload.response.ok && payload.response.result
              if (
                sharedClientEvents &&
                result &&
                typeof result === 'object' &&
                'type' in result &&
                result.type === 'agentCliUpdateFinished'
              ) {
                receiptFeed.finished?.(environment.id)
              }
              document.send('runtimeEnvironments:subscriptionEvent', {
                subscriptionId,
                ...windowPayload
              })
              // Main-side observers stay on raw host responses.
              if (payload.type === 'response' && payload.response.ok) {
                try {
                  associationObserver?.observe(payload.response.result)
                } catch (error) {
                  console.warn('[ai-vault] association observation failed', error)
                }
              }
              // After the send, so recording never delays or changes what the window gets.
              if (payload.type === 'response') {
                sharedClientEvents?.onResponse(payload.response)
                if (!relayed) {
                  recordLayoutFrame(environment.id, args.method, payload.response)
                }
              }
            }
          },
          onClose: () => {
            transportClosed = true
            sharedClientEvents?.onTransportClose()
            if (rendererGone) {
              return
            }
            const retained = remoteRuntimeSubscriptions.get(subscriptionId) ?? null
            if (retained?.setupController === setupController) {
              retained.disposeRendererLifetime()
              remoteRuntimeSubscriptions.delete(subscriptionId)
            }
          }
        },
        () => transportIsCurrent() && !setupController.signal.aborted,
        setupController.signal,
        args.background || args.wake || args.personAsked
          ? { background: args.background, wake: args.wake, personAsked: args.personAsked }
          : undefined,
        relayed ? relayedWslExecutionHost(relayed) : undefined
      )
    } catch (error) {
      if (pendingSubscriptions.get(subscriptionId) === pending) {
        pendingSubscriptions.delete(subscriptionId)
      }
      disposeRendererLifetime()
      throw error
    }
    try {
      if (pendingSubscriptions.get(subscriptionId) !== pending || setupController.signal.aborted) {
        subscription.close()
        return { subscriptionId, requestId: subscription.requestId }
      }
      await assertSubscriptionPairingCurrent(
        getUserDataPath,
        environment,
        pairingRevision,
        transportIsCurrent,
        disposeRendererLifetime,
        subscription
      )
      if (
        pendingSubscriptions.get(subscriptionId) !== pending ||
        setupController.signal.aborted ||
        rendererGone ||
        !document.isCurrent() ||
        transportClosed
      ) {
        disposeRendererLifetime()
        subscription.close()
        return { subscriptionId, requestId: subscription.requestId }
      }
      remoteRuntimeSubscriptions.set(subscriptionId, {
        setupController,
        requestId: subscription.requestId,
        environmentId: environment.id,
        method: args.method,
        ownSocket: pending.ownSocket,
        ownerWebContentsId,
        disposeRendererLifetime,
        notifyClosed,
        sendBinary: (bytes) => subscription?.sendBinary(bytes) ?? false,
        close: () => {
          disposeRendererLifetime()
          subscription?.close()
        }
      })
    } finally {
      if (pendingSubscriptions.get(subscriptionId) === pending) {
        pendingSubscriptions.delete(subscriptionId)
      }
    }
    return { subscriptionId, requestId: subscription.requestId }
  } catch (error) {
    pending.close()
    throw error
  } finally {
    if (pendingSubscriptions.get(subscriptionId) === pending) {
      pendingSubscriptions.delete(subscriptionId)
    }
    if (remoteRuntimeSubscriptions.get(subscriptionId)?.setupController !== setupController) {
      rendererLifetime.dispose()
    }
  }
}
