import {
  markEnvironmentUsedFromResponse,
  shouldUseCachedRequestConnection
} from './runtime-environment-usage-response'
import { getRuntimeEnvironmentStatus } from '../status/runtime-environment-status-probe'
import { getPreferredPairedRuntimeConnection } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../../shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { resolveEnvironment } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { parseRelayedWslHostEnvironmentId } from '../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { prepareFencedRuntimeRequest } from './runtime-environment-request-preparation'
import {
  requireWslHostWithoutStart,
  wakeIdleStoppedWslHost,
  type ManagedRuntimeCallPreparation
} from '../managed-orcad/runtime-environment-managed-tunnel'
import type * as Rpc from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import '../../../../shared/remote-runtime/requests/remote-runtime-request-socket'
import { withRuntimeUnreachableHint } from './runtime-environment-unreachable-hint'
import { enqueueRuntimeCall } from './runtime-environment-call-queue'
import { RuntimeCallDeadline } from './runtime-environment-call-deadline'
import {
  sendRemoteRuntimeConnectionRequestAbortable,
  sendRemoteRuntimeRequestAbortable
} from './runtime-environment-abortable-requests'
import { runtimeEnvironmentRevisionFailure } from './runtime-environment-revision-guard'
import {
  executeSupportRoutedCall,
  shouldRouteCallBySupport
} from './runtime-environment-support-routing'
import { shouldUseSharedControlEnvelope } from '../connections/runtime-environment-shared-control-envelope'
import { sendEnvelopedOneShotCall } from './runtime-environment-runtime-pinned-send'
import { resumeAfterIdleStop } from './runtime-environment-idle-stop-resume'
import { answerSharedHostFirst } from './runtime-environment-shared-hosts'
import { prepareSharedHostOutboundParams } from '../shared-host-folder-scope'
import { openRelayHostLink } from '../connections/runtime-environment-relay-host-link'
import {
  isRuntimeEnvironmentManuallyDisconnected,
  runtimeEnvironmentManualDisconnectReason
} from '../connectivity/runtime-environment-manual-disconnect'
import { traceTrackedRpcCall } from '../../../observability/slow-rpc-trace'

const DEFAULT_REMOTE_RUNTIME_TIMEOUT_MS = 15_000
const ENVIRONMENT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type CallOptions = {
  prepareGuard?: Rpc.RuntimeRequestGuard
  prepareRequest?: Rpc.RuntimeRequestPreparation
  signal?: AbortSignal
  expectedEnvironmentRuntimeId?: string
  preparation?: ManagedRuntimeCallPreparation
  /** Support-routed reply budget once the host is reachable; timeoutMs still bounds connect and handshake. */
  responseTimeoutMs?: number
  /** A preflight read that must not leave a control connection or status retries behind. */
  observeOnly?: true
  /** A poll, not the user: it is no use of an idle host. */
  background?: boolean
  onDispatched?: () => void
  /** The user asked for it: it may wake a WSL host Orca stopped idle (#46567). */
  wake?: boolean
  /** An explicit act, not an inferred gesture: it may reconnect a host whose server is down. */
  personAsked?: boolean
  directSendQueuedAt?: number
}

export async function callRuntimeEnvironment(
  ...args: Parameters<typeof callPairedRuntimeEnvironment>
): Promise<Rpc.RuntimeRpcResponse<unknown>> {
  const [userDataPath, selector, method, params, ...rest] = args
  const rawParams = prepareSharedHostOutboundParams(selector, method, params)
  return answerSharedHostFirst(selector, method, rawParams, (sent, sentParams) =>
    callPairedRuntimeEnvironment(userDataPath, selector, sent, sentParams, ...rest)
  )
}

/** callRuntimeEnvironment past the share's own answers; for a caller that asked them already. */
export async function callPairedRuntimeEnvironment(
  userDataPath: string,
  selector: string,
  method: string,
  params: unknown,
  timeoutMs?: number,
  expectedEnvironmentPairingRevision?: number,
  envelope?: Rpc.RuntimeOrchestrationEnvelope,
  options?: CallOptions
): Promise<Rpc.RuntimeRpcResponse<unknown>> {
  return traceTrackedRpcCall(
    {
      scope: 'remote',
      method,
      // A selector may be the user's environment name; trace only opaque ids.
      ...(ENVIRONMENT_ID_PATTERN.test(selector) ? { environmentId: selector } : {}),
      params,
      signals: [options?.signal]
    },
    () =>
      callPairedRuntimeEnvironmentInner(
        userDataPath,
        selector,
        method,
        params,
        timeoutMs,
        expectedEnvironmentPairingRevision,
        envelope,
        options
      )
  )
}

async function callPairedRuntimeEnvironmentInner(
  userDataPath: string,
  selector: string,
  method: string,
  params: unknown,
  timeoutMs?: number,
  expectedEnvironmentPairingRevision?: number,
  envelope?: Rpc.RuntimeOrchestrationEnvelope,
  options?: CallOptions
): Promise<Rpc.RuntimeRpcResponse<unknown>> {
  // A paired machine's own WSL host goes on that machine's relay, refused before sending when the
  // machine can't relay; loaded only then, so every other call keeps this module's import graph.
  if (parseRelayedWslHostEnvironmentId(selector)) {
    const { callRelayedRuntimeEnvironment } = await import('./runtime-environment-relayed-call')
    return callRelayedRuntimeEnvironment(userDataPath, selector, method, params, {
      timeoutMs,
      expectedEnvironmentPairingRevision,
      envelope,
      options
    })
  }
  const deadline = new RuntimeCallDeadline(
    timeoutMs ?? DEFAULT_REMOTE_RUNTIME_TIMEOUT_MS,
    method,
    options?.signal
  )
  try {
    return await callPairedRuntimeWithDeadline(
      deadline,
      userDataPath,
      selector,
      method,
      params,
      expectedEnvironmentPairingRevision,
      envelope,
      { ...options, signal: deadline.signal }
    )
  } finally {
    deadline.dispose()
  }
}

async function callPairedRuntimeWithDeadline(
  deadline: RuntimeCallDeadline,
  userDataPath: string,
  selector: string,
  method: string,
  params: unknown,
  expectedEnvironmentPairingRevision: number | undefined,
  envelope: Rpc.RuntimeOrchestrationEnvelope | undefined,
  options: CallOptions
): Promise<Rpc.RuntimeRpcResponse<unknown>> {
  const rawParams = prepareSharedHostOutboundParams(selector, method, params)
  if (method === 'status.get' && !options?.observeOnly) {
    let statusOptions = options
    // Why: the status probe dials on its own, so a no-start caller's WSL host is checked first.
    if (options?.preparation) {
      const { preparation, ...rest } = options
      await deadline.wait(requireWslHostWithoutStart(userDataPath, selector, preparation))
      statusOptions = rest
    }
    const environment = await deadline.wait(resolveEnvironment(userDataPath, selector))
    if (options?.wake) {
      await deadline.wait(wakeIdleStoppedWslHost(environment.id))
    }
    const failure = runtimeEnvironmentRevisionFailure(
      environment,
      expectedEnvironmentPairingRevision,
      method
    )
    return (
      failure ??
      deadline.wait(
        getRuntimeEnvironmentStatus(
          userDataPath,
          selector,
          deadline.remaining(),
          { ...statusOptions, expectedEnvironmentPairingRevision },
          expectedEnvironmentPairingRevision === undefined
        )
      )
    )
  }
  const environment = await deadline.wait(resolveEnvironment(userDataPath, selector))
  // Connect failures reject; retain the dispatched endpoint for hints because queued re-pairing can change it.
  let endpoint = getPreferredPairedRuntimeConnection(environment).endpoint
  try {
    return await enqueueRuntimeCall(
      environment.id,
      method,
      () =>
        resumeAfterIdleStop(async () => {
          deadline.resume()
          if (options?.observeOnly) {
            const current = await deadline.wait(resolveEnvironment(userDataPath, environment.id))
            const replacement = runtimeEnvironmentRevisionFailure(
              current,
              expectedEnvironmentPairingRevision,
              method,
              options.expectedEnvironmentRuntimeId
            )
            if (replacement) {
              return replacement
            }
            if (isRuntimeEnvironmentManuallyDisconnected(current.id)) {
              return {
                id: method,
                ok: false,
                error: {
                  code: 'runtime_manually_disconnected',
                  message: runtimeEnvironmentManualDisconnectReason(current.id)
                }
              }
            }
            const connection = getPreferredPairedRuntimeConnection(current)
            endpoint = connection.endpoint
            return sendRemoteRuntimeRequestAbortable(
              connection,
              method,
              rawParams,
              deadline.handOff(),
              envelope,
              options.signal,
              ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES,
              undefined,
              undefined,
              options.responseTimeoutMs
            )
          }
          const prepared = await deadline.wait(
            prepareFencedRuntimeRequest(
              userDataPath,
              environment.id,
              method,
              options?.background || options?.wake || options?.personAsked
                ? {
                    ...options.preparation,
                    background: options.background,
                    wake: options.wake,
                    personAsked: options.personAsked
                  }
                : options?.preparation,
              {
                pairingRevision: expectedEnvironmentPairingRevision,
                runtimeId: options?.expectedEnvironmentRuntimeId
              },
              options?.signal
            )
          )
          if (prepared.failure) {
            return prepared.failure
          }
          const { environment: currentEnvironment, expected } = prepared
          const pairedConnection = getPreferredPairedRuntimeConnection(currentEnvironment)
          openRelayHostLink(currentEnvironment.id, pairedConnection)
          endpoint = pairedConnection.endpoint
          const effectiveTimeoutMs = deadline.remaining()
          const sharedControlEnvelope = shouldUseSharedControlEnvelope(method, rawParams, envelope)
          const call = {
            method,
            params: rawParams,
            timeoutMs: effectiveTimeoutMs,
            responseTimeoutMs: options?.responseTimeoutMs,
            signal: options?.signal,
            prepareGuard: options?.prepareGuard,
            prepareRequest: options?.prepareRequest,
            onDispatched: options?.onDispatched,
            idlePassive: options?.background
          }
          if (envelope && !sharedControlEnvelope) {
            const response = await sendEnvelopedOneShotCall(
              { environment: currentEnvironment, connection: pairedConnection },
              { ...call, timeoutMs: deadline.handOff(), envelope },
              expected.runtimeId
            )
            markEnvironmentUsedFromResponse(userDataPath, currentEnvironment.id, response)
            return response
          }
          if (
            shouldUseCachedRequestConnection(method) &&
            !options?.prepareGuard &&
            !options?.prepareRequest
          ) {
            const response = await sendRemoteRuntimeConnectionRequestAbortable(
              currentEnvironment.id,
              pairedConnection,
              method,
              rawParams,
              deadline.handOff(),
              options?.signal
            )
            markEnvironmentUsedFromResponse(userDataPath, currentEnvironment.id, response)
            return response
          }
          if (shouldRouteCallBySupport(method, currentEnvironment.id)) {
            return deadline.wait(
              executeSupportRoutedCall({
                userDataPath,
                environment: currentEnvironment,
                ...call,
                preparationDeadline: deadline,
                responseTimeoutMs: options?.responseTimeoutMs,
                expectedPairingRevision: expected.pairingRevision,
                expectedRuntimeId: expected.runtimeId,
                envelope: sharedControlEnvelope
              })
            )
          }
          // One-shot startup/control RPCs keep repo hydration independent of stale terminal-control sockets.
          const response = await sendRemoteRuntimeRequestAbortable(
            pairedConnection,
            method,
            rawParams,
            deadline.handOff(),
            sharedControlEnvelope,
            options?.signal,
            ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES,
            options?.prepareRequest,
            options?.prepareGuard,
            options?.responseTimeoutMs
          )
          markEnvironmentUsedFromResponse(userDataPath, currentEnvironment.id, response)
          return response
        }, options?.wake === true),
      options?.signal,
      rawParams
    )
  } catch (error) {
    if (error instanceof Error && error.name !== 'AbortError') {
      error.message = withRuntimeUnreachableHint(environment, error.message, endpoint)
    }
    throw error
  }
}

export { subscribeRuntimeEnvironment } from './runtime-environment-subscription-routing'
