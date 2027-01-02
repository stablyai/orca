import { throwIfSignalAborted } from '#shared/concurrency/abort-signal-reason'
import { RemoteRuntimeClientError } from '#shared/remote-runtime/remote-runtime-client-error'
import { getPreferredPairedRuntimeConnection } from '#shared/remote-runtime/host-catalog/runtime-environments'
import { openRelayHostLink } from '../connections/runtime-environment-relay-host-link'
import { desktopRuntimeClientCapabilities } from '../connections/runtime-environment-shared-control-policy'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '#shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { IDLE_HOLDING_BROWSER_STREAMS } from '#shared/remote-runtime/protocol/orcad-runtime-capabilities'
import {
  resolveManagedRuntimeEnvironment,
  type ManagedRuntimeCallPreparation
} from '../managed-orcad/runtime-environment-managed-tunnel'
import { recordRuntimeEnvironmentUsage } from '#shared/remote-runtime/host-store/runtime-environment-usage-record'
import type * as Rpc from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { subscribeRemoteRuntimeReusingSocket } from '../connections/runtime-environment-reused-reads'
import type { RemoteRuntimeTransportSubscription } from '#shared/remote-runtime/requests/remote-runtime-subscription-contract'
import { withRuntimeUnreachableHint } from './runtime-environment-unreachable-hint'
import { decodeRuntimeEnvironmentSubscriptionEvents } from '../subscriptions/runtime-environment-subscription-events'
import { runtimeCallQueuePool } from './runtime-environment-call-queue'
import {
  isInnerRepoStatusRead,
  isQueuedSubscriptionRead
} from '#shared/remote-runtime/rpc/runtime-rpc-call-queue'
import { enqueueRuntimeSubscription } from '#shared/remote-runtime/rpc/runtime-rpc-subscription-queue'
import { CLAIM_LEGACY_JOURNAL_RETIREMENT } from '#shared/remote-runtime/protocol/legacy-journal-retirement-relay'
import { isTelemetryEnabled } from '../../../telemetry/client'
import { observeRemoteLegacyJournalRetirement } from '../subscriptions/remote-legacy-journal-retirement'
import {
  executeSupportRoutedCall,
  shouldRouteSubscriptionBySupport,
  subscribeSupportRoutedRuntimeEnvironment
} from './runtime-environment-support-routing'
import { pairedDesktopInstanceId } from '../connections/paired-desktop-instance-id'
import { prepareSharedHostOutboundParams } from '../shared-host-folder-scope'

const DEFAULT_REMOTE_RUNTIME_TIMEOUT_MS = 15_000
// A browser pane on a host's page or dev server is use the host's idle probes cannot see. A
// browser-host lease is not: it is held while it hosts pages and released two minutes after the
// last one, and on a WSL host it is idle-passive, so it never holds that host awake.
const HOLDING_STREAMS = IDLE_HOLDING_BROWSER_STREAMS

export async function subscribeRuntimeEnvironment(
  userDataPath: string,
  selector: string,
  method: string,
  params: unknown,
  timeoutMs: number | undefined,
  rawCallbacks: {
    onEvent: (
      payload:
        | { type: 'response'; response: Rpc.RuntimeRpcResponse<unknown> }
        | { type: 'binary'; bytes: Uint8Array<ArrayBufferLike> }
        | { type: 'error'; code: string; message: string }
        | { type: 'close' }
    ) => void
    onClose: () => void
  },
  isCurrent: () => boolean = () => true,
  signal?: AbortSignal,
  preparation?: ManagedRuntimeCallPreparation,
  /** Relays the stream to the paired machine's own WSL host (relayed-wsl-host-calls.ts). */
  executionHost?: `runtime:${string}`
): Promise<RemoteRuntimeTransportSubscription> {
  const rawParams = prepareSharedHostOutboundParams(selector, method, params)
  const environment = await resolveManagedRuntimeEnvironment(
    userDataPath,
    selector,
    preparation,
    method,
    signal
  )
  throwIfSignalAborted(signal)
  // Loaded only for a relayed stream: every other stream keeps this module's import graph as it was.
  const relayed = executionHost ? await import('../relayed-wsl/relayed-wsl-host-calls') : null
  const refusal = relayed?.relayedWslHostRefusal(environment.id) ?? null
  if (refusal) {
    throw new RemoteRuntimeClientError(refusal.code, refusal.message)
  }
  const retirement =
    method === 'runtime.clientEvents.subscribe' && !executionHost
      ? observeRemoteLegacyJournalRetirement(async (runtimeId, params) => {
          const response = await executeSupportRoutedCall({
            userDataPath,
            environment,
            method: CLAIM_LEGACY_JOURNAL_RETIREMENT,
            params,
            timeoutMs: DEFAULT_REMOTE_RUNTIME_TIMEOUT_MS,
            expectedRuntimeId: runtimeId,
            expectedPairingRevision: environment.pairingRevision,
            idlePassive: true,
            recordUsage: false,
            signal,
            prepareGuard: params.result
              ? undefined
              : async () => () => {
                  if (!isCurrent() || (!params.notAccepting && !isTelemetryEnabled())) {
                    throw new Error('Telemetry consent unavailable')
                  }
                }
          })
          if (!response.ok) {
            throw new Error(response.error.code)
          }
          return response.result
        }, isCurrent)
      : undefined
  let completeTimed = (): void => {}
  const callbacks = {
    onEvent: decodeRuntimeEnvironmentSubscriptionEvents(
      method,
      (event) => {
        if (event.type !== 'binary') {
          completeTimed()
        }
        rawCallbacks.onEvent(event)
      },
      isCurrent,
      retirement?.available
    ),
    onClose: () => {
      retirement?.close()
      completeTimed()
      rawCallbacks.onClose()
    }
  }
  const pairedConnection = getPreferredPairedRuntimeConnection(environment)
  openRelayHostLink(environment.id, pairedConnection)
  const effectiveTimeoutMs = timeoutMs ?? DEFAULT_REMOTE_RUNTIME_TIMEOUT_MS
  let markedUsed = false
  const markUsedOnce = (runtimeId: string): void => {
    // A relayed stream's answers carry its WSL host's runtime, never the paired machine's.
    if (markedUsed || !isCurrent() || executionHost || preparation?.background === true) {
      return
    }
    markedUsed = true
    recordRuntimeEnvironmentUsage(userDataPath, environment.id, { runtimeId })
  }
  const callbacksWithMarkUsed = {
    onResponse: (response: Rpc.RuntimeRpcResponse<unknown>) => {
      if (response.ok === true) {
        markUsedOnce(response._meta.runtimeId)
      }
      callbacks.onEvent({ type: 'response' as const, response })
    },
    onBinary: (bytes: Uint8Array<ArrayBufferLike>) =>
      callbacks.onEvent({ type: 'binary' as const, bytes }),
    onError: (error: { code: string; message: string }) =>
      callbacks.onEvent({
        type: 'error' as const,
        code: error.code,
        message: withRuntimeUnreachableHint(environment, error.message, pairedConnection.endpoint)
      }),
    onClose: () => {
      callbacks.onEvent({ type: 'close' as const })
      callbacks.onClose()
    }
  }
  // Initial connection failures reject; midstream errors use onError above.
  const connect = async (): Promise<RemoteRuntimeTransportSubscription> => {
    try {
      if (relayed && executionHost) {
        return await relayed.subscribeRelayedWslHost(
          pairedConnection,
          environment.id,
          executionHost,
          {
            method,
            params: rawParams,
            timeoutMs: effectiveTimeoutMs,
            callbacks: callbacksWithMarkUsed,
            // A stream opens on its own (a reconnect, a feed) unless a person's act marked it wake:
            // its machine must not wake the host for it once Orca stopped it idle.
            idlePassive: preparation?.background === true || preparation?.wake !== true,
            personAsked: preparation?.background !== true && preparation?.personAsked === true,
            signal
          }
        )
      }
      if (shouldRouteSubscriptionBySupport(method)) {
        return await subscribeSupportRoutedRuntimeEnvironment({
          userDataPath,
          environment,
          method,
          params: rawParams,
          timeoutMs: effectiveTimeoutMs,
          callbacks,
          isCurrent,
          signal,
          background: preparation?.background === true
        })
      }
      const transportParams =
        (method === 'terminal.multiplex' || method === 'terminal.subscribe') &&
        rawParams !== null &&
        typeof rawParams === 'object' &&
        !Array.isArray(rawParams)
          ? { ...rawParams, clientInstanceId: await pairedDesktopInstanceId(userDataPath) }
          : rawParams
      return await subscribeRemoteRuntimeReusingSocket(
        environment.id,
        pairedConnection,
        method,
        transportParams,
        effectiveTimeoutMs,
        callbacksWithMarkUsed,
        {
          // Passive like the control socket, except browser streams: no idle probe sees a page.
          clientCapabilities:
            HOLDING_STREAMS.has(method) && !preparation?.background
              ? ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES
              : desktopRuntimeClientCapabilities(environment.id),
          idlePassive: preparation?.background,
          signal
        }
      )
    } catch (error) {
      if (error instanceof Error && error.name !== 'AbortError') {
        error.message = withRuntimeUnreachableHint(
          environment,
          error.message,
          pairedConnection.endpoint
        )
      }
      throw error
    }
  }
  if (!isQueuedSubscriptionRead(method, rawParams)) {
    const subscription = await connect().catch((error: unknown) => {
      retirement?.close()
      throw error
    })
    return retirement
      ? {
          ...subscription,
          close: () => {
            retirement.close()
            subscription.close()
          }
        }
      : subscription
  }
  const subscription = await enqueueRuntimeSubscription(
    runtimeCallQueuePool,
    environment.id,
    method,
    rawParams,
    (complete) => {
      completeTimed = complete
      if (isInnerRepoStatusRead(method, rawParams)) {
        // Its window's own limit also counts the wait, so a stuck read has to leave its place here.
        const deadline = setTimeout(
          () =>
            callbacksWithMarkUsed.onError({
              code: 'runtime_timeout',
              message: `Runtime request timed out before ${method} completed`
            }),
          effectiveTimeoutMs
        )
        const clearDeadline = (): void => clearTimeout(deadline)
        completeTimed = () => {
          clearDeadline()
          complete()
        }
        signal?.addEventListener('abort', clearDeadline, { once: true })
        return connect().catch((error: unknown) => {
          clearDeadline()
          throw error
        })
      }
      return connect()
    },
    (handle) => handle.close(),
    signal
  )
  return { ...subscription, close: () => completeTimed() }
}
