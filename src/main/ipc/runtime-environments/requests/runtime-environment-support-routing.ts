import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import type { PairedRuntimeConnection } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeEnvironmentCall } from './runtime-environment-call'
import type { RuntimeCallDeadline } from './runtime-environment-call-deadline'

import {
  type KnownRuntimeEnvironment,
  getPreferredPairedRuntimeConnection
} from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { resolveEnvironment } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { recordRuntimeEnvironmentUsage } from '../../../../shared/remote-runtime/host-store/runtime-environment-usage-record'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../../shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import '../../../../shared/remote-runtime/requests/remote-runtime-request-socket'
import { subscribeRemoteRuntimeTransport } from '../../../../shared/remote-runtime/requests/remote-runtime-subscription-transport'
import type { RemoteRuntimeTransportSubscription } from '../../../../shared/remote-runtime/requests/remote-runtime-subscription-contract'
import { withRuntimeUnreachableHint } from './runtime-environment-unreachable-hint'
import {
  isRuntimeEnvironmentCapabilityOutcomeCurrent,
  type RuntimeEnvironmentCapabilityOutcome
} from '../connections/runtime-environment-capability-evidence'
import {
  runtimeEnvironmentChangedFailure,
  runtimeEnvironmentRevisionFailure
} from './runtime-environment-revision-guard'
import { supportsSharedControl } from '../connections/runtime-environment-shared-control-support'
import {
  sendRemoteRuntimeRequestAbortable,
  sendRemoteRuntimeSharedControlRequestAbortable
} from './runtime-environment-abortable-requests'
import {
  getRemoteRuntimeSharedControlDiagnostics,
  subscribeRemoteRuntimeSharedControlRequest
} from '../connections/runtime-environment-request-connections'
import { sendSupportRoutedCallOnRuntime } from './runtime-environment-runtime-pinned-send'

type SupportRoute = {
  environment: KnownRuntimeEnvironment
  connection: PairedRuntimeConnection
  outcome: Exclude<RuntimeEnvironmentCapabilityOutcome, { kind: 'stale_incarnation' }>
}

type SubscriptionCallbacks = {
  onEvent: (
    payload:
      | { type: 'response'; response: RuntimeRpcResponse<unknown> }
      | { type: 'binary'; bytes: Uint8Array<ArrayBufferLike> }
      | { type: 'error'; code: string; message: string }
      | { type: 'close' }
  ) => void
  onClose: () => void
}

export function shouldRouteCallBySupport(method: string, environmentId: string): boolean {
  if (method === 'status.get') {
    return false
  }
  if (method === 'session.tabs.list' || method === 'session.tabs.listAll') {
    // Use ready shared sockets for tab reads; one-shot recovery remains available during reconnect (#26785).
    return getRemoteRuntimeSharedControlDiagnostics(environmentId)?.state === 'ready'
  }
  return true
}

export function shouldRouteSubscriptionBySupport(method: string): boolean {
  if (method === 'browser.screencast' || method === 'terminal.multiplex') {
    return false
  }
  return (
    method === 'runtime.clientEvents.subscribe' ||
    method === 'session.tabs.subscribe' ||
    method === 'session.tabs.subscribeAll' ||
    method === 'accounts.subscribe' ||
    method === 'accounts.antigravityLoginSubscribe' ||
    method === 'notifications.subscribe' ||
    method === 'files.watch' ||
    // Every remote chat holds one; share the control socket rather than open a socket per pane.
    method === 'orchestration.workerApprovalsSubscribe'
  )
}

export function executeSupportRoutedCall(
  args: RuntimeEnvironmentCall & {
    userDataPath: string
    environment: KnownRuntimeEnvironment
    responseTimeoutMs?: number
    expectedPairingRevision?: number
    expectedRuntimeId?: string
    recordUsage?: false
    preparationDeadline?: RuntimeCallDeadline
  }
): Promise<RuntimeRpcResponse<unknown>> {
  return routeRuntimeEnvironmentCallBySupport({
    userDataPath: args.userDataPath,
    initialEnvironment: args.environment,
    method: args.method,
    timeoutMs: args.timeoutMs,
    expectedPairingRevision: args.expectedPairingRevision,
    expectedRuntimeId: args.expectedRuntimeId,
    signal: args.signal,
    supported: (route) => {
      const call = args.preparationDeadline
        ? { ...args, timeoutMs: args.preparationDeadline.handOff() }
        : args
      return args.expectedRuntimeId !== undefined
        ? sendSupportRoutedCallOnRuntime(route, call, args.expectedRuntimeId, 'shared')
        : sendRemoteRuntimeSharedControlRequestAbortable(
            route.environment.id,
            route.connection,
            args.method,
            args.params,
            call.timeoutMs,
            args.envelope,
            args.signal,
            args.prepareRequest,
            args.prepareGuard,
            args.responseTimeoutMs,
            args.idlePassive
          )
    },
    unsupported: (route) => {
      const call = args.preparationDeadline
        ? { ...args, timeoutMs: args.preparationDeadline.handOff() }
        : args
      return args.expectedRuntimeId !== undefined
        ? sendSupportRoutedCallOnRuntime(route, call, args.expectedRuntimeId, 'one-shot')
        : sendRemoteRuntimeRequestAbortable(
            route.connection,
            args.method,
            args.params,
            call.timeoutMs,
            args.envelope,
            args.signal,
            ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES,
            args.prepareRequest,
            args.prepareGuard,
            args.responseTimeoutMs
          )
    },
    markUsed: (environmentId, response) => {
      if (response.ok && args.recordUsage !== false) {
        const { runtimeId } = response._meta
        recordRuntimeEnvironmentUsage(args.userDataPath, environmentId, { runtimeId })
      }
    }
  })
}

export async function subscribeSupportRoutedRuntimeEnvironment(args: {
  userDataPath: string
  environment: KnownRuntimeEnvironment
  method: string
  params: unknown
  timeoutMs: number
  callbacks: SubscriptionCallbacks
  isCurrent: () => boolean
  signal?: AbortSignal
  /** Not the user's: neither the stream nor its cleanup is use, and it stamps no "last used". */
  background?: boolean
}): Promise<RemoteRuntimeTransportSubscription> {
  // A background stream is never use, so it is never "last used" either.
  let markedUsed = args.background === true
  let supportOutcome: SupportRoute['outcome'] | null = null
  const callbacks = subscriptionCallbacks(args, () => {
    if (
      markedUsed ||
      !args.isCurrent() ||
      (supportOutcome && !isRuntimeEnvironmentCapabilityOutcomeCurrent(supportOutcome))
    ) {
      return false
    }
    markedUsed = true
    return true
  })
  const routed = await routeRuntimeEnvironmentSubscriptionBySupport({
    userDataPath: args.userDataPath,
    environment: args.environment,
    timeoutMs: args.timeoutMs,
    isCurrent: args.isCurrent,
    signal: args.signal,
    supported: (route) => {
      supportOutcome = route.outcome
      return subscribeRemoteRuntimeSharedControlRequest(
        args.environment.id,
        route.connection,
        args.method,
        args.params,
        args.timeoutMs,
        callbacks,
        args.signal,
        args.background ? { idlePassive: true } : undefined
      )
    },
    unsupported: (route) => {
      supportOutcome = route.outcome
      return subscribeRemoteRuntimeTransport(
        route.connection,
        args.method,
        args.params,
        args.timeoutMs,
        callbacks,
        {
          clientCapabilities: ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES,
          signal: args.signal,
          ...(args.background ? { idlePassive: true } : {})
        }
      )
    }
  })
  return routed.subscription
}

export async function routeRuntimeEnvironmentCallBySupport(args: {
  userDataPath: string
  initialEnvironment: KnownRuntimeEnvironment
  method: string
  timeoutMs: number
  expectedPairingRevision?: number
  /** The caller's request was shaped for this runtime; a replacement must never receive it. */
  expectedRuntimeId?: string
  signal?: AbortSignal
  supported: (route: SupportRoute) => Promise<RuntimeRpcResponse<unknown>>
  unsupported: (route: SupportRoute) => Promise<RuntimeRpcResponse<unknown>>
  markUsed: (environmentId: string, response: RuntimeRpcResponse<unknown>) => void
}): Promise<RuntimeRpcResponse<unknown>> {
  let environment = args.initialEnvironment
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const revisionFailure = runtimeEnvironmentRevisionFailure(
      environment,
      args.expectedPairingRevision,
      args.method,
      args.expectedRuntimeId
    )
    if (revisionFailure) {
      return revisionFailure
    }
    const connection = getPreferredPairedRuntimeConnection(environment)
    const outcome = await waitForPromiseWithSignal(
      supportsSharedControl(args.userDataPath, environment, connection, args.timeoutMs),
      args.signal
    )
    if (
      outcome.kind !== 'stale_incarnation' &&
      isRuntimeEnvironmentCapabilityOutcomeCurrent(outcome)
    ) {
      // Verify identity after connection readiness, immediately before send.
      if (args.expectedRuntimeId !== undefined && outcome.runtimeId !== args.expectedRuntimeId) {
        return runtimeEnvironmentChangedFailure(environment, args.method)
      }
      const route = { environment, connection, outcome }
      const response = await (outcome.kind === 'supported'
        ? args.supported(route)
        : args.unsupported(route))
      if (isRuntimeEnvironmentCapabilityOutcomeCurrent(outcome)) {
        args.markUsed(environment.id, response)
      }
      return response
    }
    environment = await resolveEnvironment(args.userDataPath, environment.id)
  }
  return runtimeEnvironmentChangedFailure(environment, args.method)
}

export async function routeRuntimeEnvironmentSubscriptionBySupport<TSubscription>(args: {
  userDataPath: string
  environment: KnownRuntimeEnvironment
  timeoutMs: number
  isCurrent: () => boolean
  signal?: AbortSignal
  supported: (route: SupportRoute) => Promise<TSubscription>
  unsupported: (route: SupportRoute) => Promise<TSubscription>
}): Promise<{ subscription: TSubscription; outcome: SupportRoute['outcome'] }> {
  const connection = getPreferredPairedRuntimeConnection(args.environment)
  const outcome = await waitForPromiseWithSignal(
    supportsSharedControl(args.userDataPath, args.environment, connection, args.timeoutMs),
    args.signal
  )
  if (
    outcome.kind === 'stale_incarnation' ||
    !args.isCurrent() ||
    !isRuntimeEnvironmentCapabilityOutcomeCurrent(outcome)
  ) {
    throw new Error('Runtime environment pairing changed; refresh and try again')
  }
  const route = { environment: args.environment, connection, outcome }
  const subscription = await (outcome.kind === 'supported'
    ? args.supported(route)
    : args.unsupported(route))
  return { subscription, outcome }
}

function subscriptionCallbacks(
  args: Pick<
    Parameters<typeof subscribeSupportRoutedRuntimeEnvironment>[0],
    'userDataPath' | 'environment' | 'callbacks'
  >,
  shouldMarkUsed: () => boolean
) {
  const connection = getPreferredPairedRuntimeConnection(args.environment)
  return {
    onResponse: (response: RuntimeRpcResponse<unknown>) => {
      if (response.ok && shouldMarkUsed()) {
        recordRuntimeEnvironmentUsage(args.userDataPath, args.environment.id, {
          runtimeId: response._meta.runtimeId
        })
      }
      args.callbacks.onEvent({ type: 'response' as const, response })
    },
    onBinary: (bytes: Uint8Array<ArrayBufferLike>) =>
      args.callbacks.onEvent({ type: 'binary' as const, bytes }),
    onError: (error: { code: string; message: string }) =>
      args.callbacks.onEvent({
        type: 'error' as const,
        code: error.code,
        message: withRuntimeUnreachableHint(args.environment, error.message, connection.endpoint)
      }),
    onClose: () => {
      args.callbacks.onEvent({ type: 'close' as const })
      args.callbacks.onClose()
    }
  }
}
