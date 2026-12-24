import { waitForPromiseWithSignal } from '../../../../../shared/concurrency/abort-signal-reason'
import type {
  RuntimeRpcResponse,
  RuntimeRpcSuccess
} from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RpcMethodName } from '../../../../../shared/rpc-contract/rpc-params-catalog.generated'
import type { RpcResultByMethod } from '../../../../../shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParams } from '../../../../../shared/rpc-contract/rpc-send-params'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { withBrowserPaneUiRuntimeRpcSource } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-feature-interaction-source'
import { createRuntimeRpcAbortError } from './abortable-runtime-environment-call'
import { callRuntimeEnvironmentWithRevision } from './runtime-rpc-environment-call'
import { RuntimeRpcCallError } from './runtime-rpc-result'
import {
  hasRecentUserGestureFor,
  isBackgroundRuntimeCall,
  isRelayedHostCatchUpRead
} from './runtime-rpc-background-read'
import { captureRuntimeEnvironmentRequestRevision } from '../environment-revisions/runtime-environment-revision'
import {
  runtimeRequestGuard,
  type RuntimeRpcTarget
} from '../environment-revisions/runtime-target-pairing'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { ensureRuntimeEnvironmentCompatible } from '../compatibility/runtime-compatibility-probe'
import { clearRuntimeCompatibilityCache } from '../compatibility/runtime-compatibility-cache'
import { parseRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import {
  relistRelayedWslHostAfterRefusal,
  relistRelayedWslHostAfterWake
} from '../../hosts/relayed-wsl-hosts/relayed-wsl-host-catalog'

type RuntimeRpcCallOptions = {
  timeoutMs?: number
  /** Reply budget once the host is reachable; timeoutMs still bounds compatibility and connect. */
  responseTimeoutMs?: number
  suppressFeatureInteraction?: boolean
  reuseRecentCompatibilityFailure?: boolean
  skipCompatibilityCheck?: boolean
  signal?: AbortSignal
  /** Opt-in: route a local call through runtime:subscribe so aborting `signal` cancels main-process work. */
  abortableLocal?: boolean
  /** Stops waiting for compatibility without changing how the admitted RPC is transported. */
  admissionSignal?: AbortSignal
  expectedEnvironmentPairingRevision?: number
  expectedEnvironmentRuntimeId?: string
  beforeSend?: () => void
  paramsForStatus?: (status: RuntimeStatus | null) => unknown
  /** A poll or refresh the user didn't ask for: no use of an idle WSL host (#46567). */
  background?: boolean
  /** The user asked for it: it may wake a WSL host Orca stopped idle. Defaults to a recent gesture. */
  wake?: boolean
  /** Lets it reconnect a host whose server is down. Defaults to an explicit `wake: true`, never to
   *  the gesture; false for a follow-up a timer sends. */
  personAsked?: boolean
  /** A paired host keeps this orchestration write's receipt under this key, as local IPC does.
   *  Not with `signal`: an abortable call carries none. */
  orchestrationRequestId?: string
}

type TypedReplyMethod = keyof RpcResultByMethod

type TypedCallRest<Method extends TypedReplyMethod> =
  undefined extends RpcSendParams<Method>
    ? [params?: RpcSendParams<Method>, options?: RuntimeRpcCallOptions]
    : [params: RpcSendParams<Method>, options?: RuntimeRpcCallOptions]

/** Without an explicit result type, a method in RpcResultByMethod must use the typed overload. */
type UntypedReplyMethod<Method extends RpcMethodName> = RpcMethodName extends Method
  ? RpcMethodName
  : Method extends TypedReplyMethod
    ? `params do not match the schema of ${Method}` // Shown in the error, which names only this overload.
    : Method

export async function callRuntimeRpc<Method extends TypedReplyMethod>(
  target: RuntimeClientTarget,
  method: Method,
  ...rest: TypedCallRest<Method>
): Promise<RpcResultByMethod[Method]>
export async function callRuntimeRpc<TResult, Method extends RpcMethodName = RpcMethodName>(
  target: RuntimeClientTarget,
  method: UntypedReplyMethod<Method>,
  params?: unknown,
  options?: RuntimeRpcCallOptions
): Promise<NoInfer<TResult>>
export async function callRuntimeRpc<TResult>(
  target: RuntimeClientTarget,
  method: RpcMethodName,
  params?: unknown,
  options: RuntimeRpcCallOptions = {}
): Promise<TResult> {
  return (await callRuntimeRpcResponse<TResult>(target, method, params, options)).result
}

async function callLocalRuntimeRpcAbortable(
  method: string,
  params: unknown,
  signal: AbortSignal
): Promise<RuntimeRpcResponse<unknown>> {
  if (signal.aborted) {
    throw createRuntimeRpcAbortError()
  }
  return new Promise<RuntimeRpcResponse<unknown>>((resolve, reject) => {
    let settled = false
    let handle: { unsubscribe: () => void } | null = null
    const cleanup = () => {
      signal.removeEventListener('abort', onAbort)
      handle?.unsubscribe()
      handle = null
    }
    const onAbort = () => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      reject(createRuntimeRpcAbortError())
    }
    signal.addEventListener('abort', onAbort, { once: true })
    void window.api.runtime
      .subscribe({ method, params }, (response) => {
        if (settled) {
          return
        }
        settled = true
        cleanup()
        resolve(response)
      })
      .then(
        (opened) => {
          if (settled) {
            opened.unsubscribe()
            return
          }
          handle = opened
        },
        (error) => {
          if (settled) {
            return
          }
          settled = true
          cleanup()
          reject(error)
        }
      )
  })
}

export async function callRuntimeRpcResponse<Method extends TypedReplyMethod>(
  target: RuntimeClientTarget,
  method: Method,
  ...rest: TypedCallRest<Method>
): Promise<RuntimeRpcSuccess<RpcResultByMethod[Method]>>
export async function callRuntimeRpcResponse<TResult, Method extends RpcMethodName = RpcMethodName>(
  target: RuntimeClientTarget,
  method: UntypedReplyMethod<Method>,
  params?: unknown,
  options?: RuntimeRpcCallOptions
): Promise<RuntimeRpcSuccess<NoInfer<TResult>>>
export async function callRuntimeRpcResponse<TResult>(
  target: RuntimeClientTarget,
  method: RpcMethodName,
  params?: unknown,
  options: RuntimeRpcCallOptions = {}
): Promise<RuntimeRpcSuccess<TResult>> {
  // Captured before any await: whether a person asked for it decides what it may wake.
  const person = options.wake ?? isPersonCall(target, params, options)
  const personAsked =
    !isBackgroundRuntimeCall(options.background, params) &&
    (options.personAsked ?? options.wake === true)
  try {
    const response = await callRuntimeRpcResponseOnce<TResult>(target, method, params, {
      ...options,
      wake: person,
      personAsked
    })
    // Only a person's call follows a host awake: an automatic one that reached an idle host must
    // not set its streams and catalog reads to keep it up (E9).
    if (target.kind === 'environment' && person) {
      void relistRelayedWslHostAfterWake(target.environmentId)
    }
    return response
  } catch (error) {
    if (relayedHostRefused(target, error)) {
      void relistRelayedWslHostAfterRefusal(target.environmentId)
    }
    if (!relayedRuntimeMoved(target, error)) {
      throw error
    }
    // Why: another window taught main this relayed WSL host's new runtime; read it once here too.
    clearRuntimeCompatibilityCache(target.environmentId)
    await ensureRuntimeEnvironmentCompatible(target.environmentId, { timeoutMs: options.timeoutMs })
    // A caller's own pin is its fence: it reads the new runtime on its next attempt, never here.
    if (options.expectedEnvironmentRuntimeId !== undefined) {
      throw error
    }
    return await callRuntimeRpcResponseOnce<TResult>(target, method, params, {
      ...options,
      wake: person,
      personAsked
    })
  }
}

function relayedHostRefused(
  target: RuntimeClientTarget,
  error: unknown
): target is Extract<RuntimeClientTarget, { kind: 'environment' }> {
  return (
    target.kind === 'environment' &&
    parseRelayedWslHostEnvironmentId(target.environmentId) !== null &&
    error instanceof RuntimeRpcCallError &&
    error.code === 'remote_runtime_unavailable'
  )
}

function relayedRuntimeMoved(
  target: RuntimeClientTarget,
  error: unknown
): target is Extract<RuntimeClientTarget, { kind: 'environment' }> {
  return (
    target.kind === 'environment' &&
    parseRelayedWslHostEnvironmentId(target.environmentId) !== null &&
    error instanceof RuntimeRpcCallError &&
    error.code === 'runtime_environment_changed'
  )
}

/** Made while the user acts on this host: only such a call may boot or wake a stopped host. */
function isPersonCall(
  target: RuntimeClientTarget,
  params: unknown,
  options: RuntimeRpcCallOptions
): boolean {
  return (
    !isBackgroundRuntimeCall(options.background, params) &&
    target.kind === 'environment' &&
    hasRecentUserGestureFor(target.environmentId)
  )
}

async function callRuntimeRpcResponseOnce<TResult>(
  target: RuntimeRpcTarget,
  method: string,
  params: unknown,
  options: RuntimeRpcCallOptions
): Promise<RuntimeRpcSuccess<TResult>> {
  if (options.signal?.aborted || options.admissionSignal?.aborted) {
    throw createRuntimeRpcAbortError()
  }
  const background =
    isBackgroundRuntimeCall(options.background, params) ||
    (options.wake !== true &&
      target.kind === 'environment' &&
      isRelayedHostCatchUpRead(target.environmentId, method))
  const wake = options.wake ?? isPersonCall(target, params, options)
  const expectedEnvironmentPairingRevision =
    target.kind === 'environment'
      ? captureRuntimeEnvironmentRequestRevision(
          target.environmentId,
          options.expectedEnvironmentPairingRevision ?? target[runtimeRequestGuard]?.revision
        )
      : undefined
  const compatibilityStatus =
    target.kind === 'environment' &&
    method !== 'status.get' &&
    options.skipCompatibilityCheck !== true
      ? await waitForPromiseWithSignal(
          ensureRuntimeEnvironmentCompatible(target.environmentId, {
            ...options,
            expectedEnvironmentPairingRevision,
            wake,
            background
          }),
          options.admissionSignal ?? options.signal
        )
      : null
  if (options.signal?.aborted || options.admissionSignal?.aborted) {
    throw createRuntimeRpcAbortError()
  }
  const selectedParams = options.paramsForStatus
    ? options.paramsForStatus(compatibilityStatus)
    : params
  const nextParams = options.suppressFeatureInteraction
    ? withBrowserPaneUiRuntimeRpcSource(selectedParams)
    : selectedParams
  target[runtimeRequestGuard]?.assertCurrent()
  options.beforeSend?.()
  const response =
    target.kind === 'local'
      ? options.abortableLocal &&
        options.signal &&
        typeof window.api.runtime.subscribe === 'function'
        ? await callLocalRuntimeRpcAbortable(method, nextParams, options.signal)
        : await window.api.runtime.call({ method, params: nextParams })
      : await callRuntimeEnvironmentWithRevision({
          environmentId: target.environmentId,
          method,
          params: nextParams,
          timeoutMs: options.timeoutMs,
          ...(options.responseTimeoutMs !== undefined
            ? { responseTimeoutMs: options.responseTimeoutMs }
            : {}),
          signal: options.signal,
          expectedEnvironmentPairingRevision,
          expectedEnvironmentRuntimeId:
            options.expectedEnvironmentRuntimeId ??
            (options.paramsForStatus ? compatibilityStatus?.runtimeId : undefined),
          background,
          wake,
          personAsked: options.personAsked,
          ...(options.orchestrationRequestId
            ? { orchestrationRequestId: options.orchestrationRequestId }
            : {})
        })
  return successOf<TResult>(response, target)
}

function successOf<TResult>(
  response: unknown,
  target: RuntimeClientTarget
): RuntimeRpcSuccess<TResult> {
  const envelope = response as RuntimeRpcResponse<TResult>
  if (!envelope.ok) {
    throw new RuntimeRpcCallError(envelope, target)
  }
  return envelope
}
