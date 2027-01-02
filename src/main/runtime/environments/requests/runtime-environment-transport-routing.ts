import {
  markEnvironmentUsedFromResponse,
  shouldUseCachedRequestConnection
} from './runtime-environment-usage-response'
import { getRuntimeEnvironmentStatus } from '../status/runtime-environment-status-probe'
import { getPreferredPairedRuntimeConnection } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../../shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { resolveEnvironment } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { parseRelayedWslHostEnvironmentId } from '../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { runtimeEnvironmentCallFailure } from './runtime-environment-call-failure'
import { prepareFencedRuntimeRequest } from './runtime-environment-request-preparation'
import {
  holdStatusReadToIdleStop,
  requireWslHostWithoutStart,
  wakeIdleStoppedWslHost,
  type ManagedRuntimeCallPreparation
} from '../managed-orcad/runtime-environment-managed-tunnel'
import type * as Rpc from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { withRuntimeUnreachableHint } from './runtime-environment-unreachable-hint'
import { runtimeCallQueuePool } from './runtime-environment-call-queue'
import {
  sendRemoteRuntimeConnectionRequestAbortable,
  sendRemoteRuntimeRequestAbortable
} from './runtime-environment-abortable-requests'
import { runtimeEnvironmentRevisionFailure } from './runtime-environment-revision-guard'
import {
  executeSupportRoutedCall,
  shouldRouteCallBySupport
} from './runtime-environment-support-routing'
import { getAcceptedRuntimeEnvironmentCapabilityOutcome } from '../connections/runtime-environment-capability-evidence'
import { shouldUseSharedControlEnvelope } from '../connections/runtime-environment-shared-control-envelope'
import { sendEnvelopedOneShotCall } from './runtime-environment-runtime-pinned-send'
import { resumeAfterIdleStop } from './runtime-environment-idle-stop-resume'
import { answerSharedHostFirst } from '../../../bots/shared-with-me/runtime-environment-shared-hosts'
import { prepareSharedHostOutboundParams } from '../shared-host-folder-scope'
import { openRelayHostLink } from '../connections/runtime-environment-relay-host-link'
import {
  isRuntimeEnvironmentManuallyDisconnected,
  runtimeEnvironmentManualDisconnectReason
} from '../connectivity/runtime-environment-manual-disconnect'
import { RpcDispatchObservation } from '#shared/remote-runtime/requests/remote-runtime-dispatch-observation'
import { traceTrackedRpcCall } from '../../../observability/slow-rpc-trace'
import { sendDesktopOneShotRequest } from './desktop-staged-reply-policy'
import { refuseTooOldServer } from './too-old-server-refusal'

import { isStatusResourcesRead } from '#shared/rpc-contract/host-management/status-params'
const DEFAULT_REMOTE_RUNTIME_TIMEOUT_MS = 15_000
const ENVIRONMENT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type ServerPairing = { revision?: number; incarnation?: string }

export type CallOptions = {
  prepareGuard?: Rpc.RuntimeRequestGuard
  prepareRequest?: Rpc.RuntimeRequestPreparation
  signal?: AbortSignal
  expectedEnvironmentRuntimeId?: string
  preparation?: ManagedRuntimeCallPreparation
  /** Support-routed reply budget once the host is reachable; timeoutMs still bounds connect and handshake. */
  responseTimeoutMs?: number
  /** A chat picture: it waits in places of its own. */
  chatImage?: boolean
  /** A preflight read that must not leave a control connection or status retries behind. */
  observeOnly?: true
  /** A poll, not the user: it is no use of an idle host. */
  background?: boolean
  onDispatched?: () => void
  /** The user asked for it: it may wake a WSL host Orca stopped idle (#46567). */
  wake?: boolean
  /** A relayed WSL follow-up already waited for the host to wake. */
  wakeBudget?: false
  pairing?: ServerPairing
  /** Whether a window's own document asked; the core answers a teammate view for nothing else. */
  fromWindow?: boolean
  /** An explicit act, not an inferred gesture: it may reconnect a host whose server is down. */
  personAsked?: boolean
  directSendQueuedAt?: number
  /** The call is a phone's or another app's, which decides for itself how old a server may be. */
  relayed?: true
}

/** A window's calls skip this: the window checks the server's age itself. */
export async function callRuntimeEnvironment(
  ...args: Parameters<typeof callPairedRuntimeEnvironment>
): Promise<Rpc.RuntimeRpcResponse<unknown>> {
  const [userDataPath, selector, method, params, ...rest] = args
  const rawParams = prepareSharedHostOutboundParams(selector, method, params)
  return answerSharedHostFirst(
    selector,
    method,
    rawParams,
    async (sent, sentParams) =>
      (rest[3]?.relayed ? null : await refuseTooOldServer(userDataPath, selector, sent)) ??
      callPairedRuntimeEnvironment(userDataPath, selector, sent, sentParams, ...rest)
  )
}

/** callRuntimeEnvironment past the share's own answers; for a caller that asked them already. */
export function callPairedRuntimeEnvironment(
  userDataPath: string,
  selector: string,
  method: string,
  params: unknown,
  timeoutMs?: number,
  expectedEnvironmentPairingRevision?: number,
  envelope?: Rpc.RuntimeOrchestrationEnvelope,
  options?: CallOptions
): Promise<Rpc.RuntimeRpcResponse<unknown>> {
  const startedAt = performance.now()
  const obs = new RpcDispatchObservation(method)
  return traceTrackedRpcCall(
    {
      scope: 'remote',
      method,
      // A selector may be the user's environment name; trace only opaque ids.
      ...(ENVIRONMENT_ID_PATTERN.test(selector) ? { environmentId: selector } : {}),
      params,
      startedAt,
      signals: [options?.signal],
      readDetails: (endAt) => readClientCallDetails(obs, startedAt, endAt)
    },
    () =>
      obs.observe(() =>
        callPairedRuntimeEnvironmentInner({
          obs,
          userDataPath,
          selector,
          method,
          params,
          timeoutMs,
          expectedEnvironmentPairingRevision,
          envelope,
          options
        })
      )
  )
}

function readClientCallDetails(obs: RpcDispatchObservation, startedAt: number, endAt: number) {
  const { queuedAt, dequeuedAt, sentAt, requestId } = obs
  const queue = queuedAt === undefined ? 0 : (dequeuedAt ?? endAt) - queuedAt
  return {
    requestId,
    attributes: {
      ...(queuedAt !== undefined && { 'rpc.queue_ms': Math.round(queue) }),
      'rpc.prep_ms': Math.round((sentAt ?? endAt) - startedAt - queue),
      ...(sentAt !== undefined && { 'rpc.wire_ms': Math.round(endAt - sentAt) })
    }
  }
}

type PairedRuntimeCall = {
  obs: RpcDispatchObservation
  userDataPath: string
  selector: string
  method: string
  params: unknown
  timeoutMs?: number
  expectedEnvironmentPairingRevision?: number
  envelope?: Rpc.RuntimeOrchestrationEnvelope
  options?: CallOptions
}

async function callPairedRuntimeEnvironmentInner({
  obs,
  userDataPath,
  selector,
  method,
  params,
  timeoutMs,
  expectedEnvironmentPairingRevision,
  envelope,
  options
}: PairedRuntimeCall): Promise<Rpc.RuntimeRpcResponse<unknown>> {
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
  const rawParams = prepareSharedHostOutboundParams(selector, method, params)
  if (method === 'status.get' && !options?.observeOnly && !isStatusResourcesRead(params)) {
    let statusOptions = options
    // Why: the status probe dials on its own, so a no-start caller's WSL host is checked first.
    if (options?.preparation) {
      const { preparation, ...rest } = options
      await requireWslHostWithoutStart(userDataPath, selector, preparation)
      statusOptions = rest
    }
    const environment = await resolveEnvironment(userDataPath, selector)
    if (options?.wake) {
      await wakeIdleStoppedWslHost(environment.id)
    } else {
      try {
        await holdStatusReadToIdleStop(environment.id, options?.background === true)
      } catch (error) {
        // Its callers read a failed status from the response.
        const refusal = runtimeEnvironmentCallFailure(environment, method, error)
        if (refusal) {
          return refusal
        }
        throw error
      }
    }
    const failure = runtimeEnvironmentRevisionFailure(
      environment,
      expectedEnvironmentPairingRevision,
      method
    )
    return (
      failure ??
      getRuntimeEnvironmentStatus(
        userDataPath,
        selector,
        timeoutMs,
        { ...statusOptions, expectedEnvironmentPairingRevision },
        expectedEnvironmentPairingRevision === undefined
      )
    )
  }
  const environment = await resolveEnvironment(userDataPath, selector)
  // Connect failures reject; retain the dispatched endpoint for hints because queued re-pairing can change it.
  const connection = getPreferredPairedRuntimeConnection(environment)
  let endpoint = connection.endpoint
  try {
    return await runtimeCallQueuePool.enqueue(
      environment.id,
      method,
      obs.wrapQueued(() =>
        resumeAfterIdleStop(async () => {
          obs.reset()
          if (options?.observeOnly) {
            const current = await resolveEnvironment(userDataPath, environment.id)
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
            return sendDesktopOneShotRequest(connection, {
              method,
              params: rawParams,
              timeoutMs: timeoutMs ?? DEFAULT_REMOTE_RUNTIME_TIMEOUT_MS,
              envelope,
              signal: options.signal,
              responseTimeoutMs: options.responseTimeoutMs
            })
          }
          const prepared = await prepareFencedRuntimeRequest(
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
          if (prepared.failure) {
            return prepared.failure
          }
          const { environment: currentEnvironment, expected } = prepared
          const pairedConnection = getPreferredPairedRuntimeConnection(currentEnvironment)
          openRelayHostLink(currentEnvironment.id, pairedConnection)
          endpoint = pairedConnection.endpoint
          const effectiveTimeoutMs = timeoutMs ?? DEFAULT_REMOTE_RUNTIME_TIMEOUT_MS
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
              { ...call, envelope },
              expected.runtimeId
            )
            markEnvironmentUsedFromResponse(userDataPath, currentEnvironment.id, response)
            return response
          }
          const cachedSend =
            shouldUseCachedRequestConnection(method) &&
            !options?.prepareGuard &&
            !options?.prepareRequest
          const supportRouted =
            !cachedSend && shouldRouteCallBySupport(method, currentEnvironment.id)
          // Only a support-routed send proves its runtime on the socket; others hold to the saved id.
          const unproven = supportRouted
            ? null
            : runtimeEnvironmentRevisionFailure(
                currentEnvironment,
                expected.pairingRevision,
                method,
                expected.runtimeId
              )
          if (unproven) {
            return unproven
          }
          if (cachedSend) {
            const response = await sendRemoteRuntimeConnectionRequestAbortable(
              currentEnvironment.id,
              pairedConnection,
              method,
              rawParams,
              effectiveTimeoutMs,
              options?.signal
            )
            markEnvironmentUsedFromResponse(userDataPath, currentEnvironment.id, response)
            return response
          }
          if (supportRouted) {
            return executeSupportRoutedCall({
              userDataPath,
              environment: currentEnvironment,
              ...call,
              // Polled for every machine at once; each stamp would rewrite the saved servers.
              ...(method === 'diagnostics.hostLoad' ? { recordUsage: false as const } : {}),
              responseTimeoutMs: options?.responseTimeoutMs,
              expectedPairingRevision: expected.pairingRevision,
              expectedRuntimeId: expected.runtimeId,
              envelope: sharedControlEnvelope
            })
          }
          // One-shot startup/control RPCs keep repo hydration independent of stale terminal-control sockets.
          const response = await sendRemoteRuntimeRequestAbortable(
            pairedConnection,
            method,
            rawParams,
            effectiveTimeoutMs,
            sharedControlEnvelope,
            options?.signal,
            ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES,
            options?.prepareRequest,
            options?.prepareGuard,
            options?.responseTimeoutMs
          )
          markEnvironmentUsedFromResponse(userDataPath, currentEnvironment.id, response)
          return response
        }, options?.wake === true)
      ),
      0,
      options?.signal,
      rawParams,
      {
        chatImage: options?.chatImage,
        sharedControl:
          getAcceptedRuntimeEnvironmentCapabilityOutcome(
            environment.id,
            connection,
            environment.runtimeId
          )?.kind === 'supported'
      }
    )
  } catch (error) {
    if (error instanceof Error && error.name !== 'AbortError') {
      error.message = withRuntimeUnreachableHint(environment, error.message, endpoint)
    }
    throw error
  }
}

export { subscribeRuntimeEnvironment } from './runtime-environment-subscription-routing'
