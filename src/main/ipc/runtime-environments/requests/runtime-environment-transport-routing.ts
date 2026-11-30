import {
  markEnvironmentUsedFromResponse,
  shouldUseCachedRequestConnection
} from './runtime-environment-usage-response'
import { getRuntimeEnvironmentStatus } from '../status/runtime-environment-status-probe'
import { getPreferredPairedRuntimeConnection } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../../shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { resolveEnvironment } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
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
import {
  isAbortSignalReason,
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../shared/concurrency/abort-signal-reason'

const DEFAULT_REMOTE_RUNTIME_TIMEOUT_MS = 15_000

export async function callRuntimeEnvironment(
  userDataPath: string,
  selector: string,
  method: string,
  params: unknown,
  timeoutMs?: number,
  expectedEnvironmentPairingRevision?: number,
  envelope?: Rpc.RuntimeOrchestrationEnvelope,
  options?: {
    prepareGuard?: Rpc.RuntimeRequestGuard
    prepareRequest?: Rpc.RuntimeRequestPreparation
    signal?: AbortSignal
    expectedEnvironmentRuntimeId?: string
    preparation?: ManagedRuntimeCallPreparation
    /** Support-routed reply budget once the host is reachable; timeoutMs still bounds connect and handshake. */
    responseTimeoutMs?: number
    /** A poll, not the user: it is no use of an idle host. */
    background?: boolean
    /** The user asked for it: it may wake a WSL host Orca stopped idle (#46567). */
    wake?: boolean
  }
): Promise<Rpc.RuntimeRpcResponse<unknown>> {
  const signal = options?.signal
  throwIfSignalAborted(signal)
  const resolveTarget = () =>
    waitForPromiseWithSignal(resolveEnvironment(userDataPath, selector), signal)
  if (method === 'status.get') {
    let statusOptions = options
    // Why: the status probe dials on its own, so a no-start caller's WSL host is checked first.
    if (options?.preparation) {
      const { preparation, ...rest } = options
      await waitForPromiseWithSignal(
        requireWslHostWithoutStart(userDataPath, selector, preparation, signal),
        signal
      )
      statusOptions = rest
    }
    const environment = await resolveTarget()
    throwIfSignalAborted(signal)
    if (options?.wake) {
      await waitForPromiseWithSignal(wakeIdleStoppedWslHost(environment.id), signal)
    }
    throwIfSignalAborted(signal)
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
        statusOptions,
        expectedEnvironmentPairingRevision === undefined
      )
    )
  }
  const environment = await resolveTarget()
  // Connect failures reject; retain the dispatched endpoint for hints because queued re-pairing can change it.
  let endpoint = getPreferredPairedRuntimeConnection(environment).endpoint
  try {
    return await enqueueRuntimeCall(
      environment.id,
      method,
      () =>
        resumeAfterIdleStop(async () => {
          throwIfSignalAborted(signal)
          const prepared = await waitForPromiseWithSignal(
            prepareFencedRuntimeRequest(
              userDataPath,
              environment.id,
              method,
              options?.background || options?.wake
                ? { ...options.preparation, background: options.background, wake: options.wake }
                : options?.preparation,
              {
                pairingRevision: expectedEnvironmentPairingRevision,
                runtimeId: options?.expectedEnvironmentRuntimeId
              },
              signal
            ),
            signal
          )
          throwIfSignalAborted(signal)
          if (prepared.failure) {
            return prepared.failure
          }
          const { environment: currentEnvironment, expected } = prepared
          const pairedConnection = getPreferredPairedRuntimeConnection(currentEnvironment)
          endpoint = pairedConnection.endpoint
          const effectiveTimeoutMs = timeoutMs ?? DEFAULT_REMOTE_RUNTIME_TIMEOUT_MS
          const sharedControlEnvelope = shouldUseSharedControlEnvelope(method, params, envelope)
          const call = {
            method,
            params,
            timeoutMs: effectiveTimeoutMs,
            signal: options?.signal,
            prepareGuard: options?.prepareGuard,
            prepareRequest: options?.prepareRequest,
            idlePassive: options?.background
          }
          if (envelope && !sharedControlEnvelope) {
            const response = await sendEnvelopedOneShotCall(
              { environment: currentEnvironment, connection: pairedConnection },
              { ...call, envelope },
              expected.runtimeId
            )
            throwIfSignalAborted(signal)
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
              params,
              effectiveTimeoutMs,
              options?.signal
            )
            throwIfSignalAborted(signal)
            markEnvironmentUsedFromResponse(userDataPath, currentEnvironment.id, response)
            return response
          }
          if (shouldRouteCallBySupport(method, currentEnvironment.id)) {
            return waitForPromiseWithSignal(
              executeSupportRoutedCall({
                userDataPath,
                environment: currentEnvironment,
                ...call,
                responseTimeoutMs: options?.responseTimeoutMs,
                expectedPairingRevision: expected.pairingRevision,
                expectedRuntimeId: expected.runtimeId,
                envelope: sharedControlEnvelope
              }),
              signal
            )
          }
          // One-shot startup/control RPCs keep repo hydration independent of stale terminal-control sockets.
          const response = await sendRemoteRuntimeRequestAbortable(
            pairedConnection,
            method,
            params,
            effectiveTimeoutMs,
            sharedControlEnvelope,
            options?.signal,
            ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES,
            options?.prepareRequest,
            options?.prepareGuard
          )
          throwIfSignalAborted(signal)
          markEnvironmentUsedFromResponse(userDataPath, currentEnvironment.id, response)
          return response
        }, options?.wake === true),
      options?.signal,
      params
    )
  } catch (error) {
    if (
      error instanceof Error &&
      !(error instanceof DOMException) &&
      error.name !== 'AbortError' &&
      !isAbortSignalReason(signal, error)
    ) {
      error.message = withRuntimeUnreachableHint(environment, error.message, endpoint)
    }
    throw error
  }
}

export { subscribeRuntimeEnvironment } from './runtime-environment-subscription-routing'
