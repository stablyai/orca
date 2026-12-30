import {
  RuntimeConnectionChangedBeforeSendError,
  unwrapRuntimeRpcResult
} from '../../../runtime/rpc/calls/runtime-rpc-result'
import type { PreloadApi } from '../../../../../preload/api-types'
import type { WebRuntimeSubscribeOptions } from './web-runtime-subscription-contract'
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { Worktree } from '#shared/worktree/types'
import {
  getClientForEnvironment,
  observeWebRuntimeStatus,
  manuallyDisconnectedEnvironmentIds,
  manuallyDisconnectedResponse,
  requireActiveEnvironment,
  resolveEnvironment,
  runtimeCallQueuePool,
  updateEnvironmentFromResponse
} from './web-runtime-session'
import { gitWriteRpcResponseTimeoutMs } from '#shared/git/commands/git-write-rpc-timeout'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type {
  ParamsThen,
  TypedReplyMethod,
  UntypedReplyMethod
} from '#shared/rpc-contract/rpc-typed-call'
import { RUNTIME_CONNECTION_CHANGED_MESSAGE } from './web-runtime-request-registry'

export type WebRuntimeResultCaller = {
  <Method extends TypedReplyMethod>(
    method: Method,
    ...rest: ParamsThen<RpcSendParams<Method>, [timeoutMs?: number]>
  ): Promise<RpcResultByMethod[Method]>
  <TResult, Method extends string = string>(
    method: UntypedReplyMethod<Method, string>,
    params?: unknown,
    timeoutMs?: number
  ): Promise<TResult>
}

export type WebRuntimeEnvelopeCaller = {
  <Method extends TypedReplyMethod>(
    method: Method,
    ...rest: ParamsThen<RpcSendParams<Method>, [timeoutMs?: number]>
  ): Promise<RuntimeRpcResponse<RpcResultByMethod[Method]>>
  <TResult, Method extends string = string>(
    method: UntypedReplyMethod<Method, string>,
    params?: unknown,
    timeoutMs?: number
  ): Promise<RuntimeRpcResponse<TResult>>
}

type ObserveRuntimeResponse = (environment: ReturnType<typeof requireActiveEnvironment>) => boolean

export async function callRuntimeEnvelope<Method extends TypedReplyMethod>(
  method: Method,
  ...rest: ParamsThen<
    RpcSendParams<Method>,
    [
      timeoutMs?: number,
      responseTimeoutMs?: number,
      beforeSend?: () => void,
      shouldObserve?: ObserveRuntimeResponse
    ]
  >
): Promise<RuntimeRpcResponse<RpcResultByMethod[Method]>>
export async function callRuntimeEnvelope<TResult = unknown, Method extends string = string>(
  method: UntypedReplyMethod<Method, string>,
  params?: unknown,
  timeoutMs?: number,
  responseTimeoutMs?: number,
  beforeSend?: () => void,
  shouldObserve?: ObserveRuntimeResponse
): Promise<RuntimeRpcResponse<TResult>>
export async function callRuntimeEnvelope<TResult = unknown>(
  method: string,
  params?: unknown,
  timeoutMs?: number,
  responseTimeoutMs = gitWriteRpcResponseTimeoutMs(method),
  beforeSend?: () => void,
  shouldObserve?: ObserveRuntimeResponse
): Promise<RuntimeRpcResponse<TResult>> {
  const environment = requireActiveEnvironment()
  if (manuallyDisconnectedEnvironmentIds.has(environment.id)) {
    return manuallyDisconnectedResponse(environment)
  }
  const response = await runtimeCallQueuePool.enqueue(
    environment.id,
    method,
    () => {
      if (manuallyDisconnectedEnvironmentIds.has(environment.id)) {
        return Promise.resolve(manuallyDisconnectedResponse(environment))
      }
      beforeSend?.()
      return getClientForEnvironment(environment).call(method, params, {
        beforeSend,
        timeoutMs,
        ...(responseTimeoutMs !== undefined ? { responseTimeoutMs } : {})
      })
    },
    0,
    undefined,
    params
  )
  if (manuallyDisconnectedEnvironmentIds.has(environment.id)) {
    return manuallyDisconnectedResponse(environment)
  }
  if (!shouldObserve || shouldObserve(environment)) {
    updateEnvironmentFromResponse(environment, response)
  }
  return response as RuntimeRpcResponse<TResult>
}

export function assertEnvironmentPairing(selector: string, expectedRevision?: number): void {
  const current = resolveEnvironment(selector)
  if (
    expectedRevision !== undefined &&
    (current.pairingRevision ?? current.createdAt) !== expectedRevision
  ) {
    throw new RuntimeConnectionChangedBeforeSendError(
      'The paired Orca server changed while the request was in progress.'
    )
  }
}

/** Per client (epochs restart with each client): the connection whose runtime last answered a status probe. */
const probedConnections = new WeakMap<object, { epoch: number; runtimeId: string }>()

function responseRuntimeId(response: unknown): string | undefined {
  if (typeof response !== 'object' || response === null || !('_meta' in response)) {
    return undefined
  }
  const meta: unknown = response._meta
  return typeof meta === 'object' && meta !== null && 'runtimeId' in meta
    ? typeof meta.runtimeId === 'string'
      ? meta.runtimeId
      : undefined
    : undefined
}

type RuntimeClient = ReturnType<typeof getClientForEnvironment>

async function probeRuntimeStatus(
  client: RuntimeClient,
  params: unknown,
  timeoutMs: number | undefined,
  force?: true,
  signal?: AbortSignal
): Promise<RuntimeRpcResponse<unknown>> {
  const epoch = client.connectionEpoch
  const response = await client.call('status.get', params, {
    timeoutMs,
    signal,
    ...(force ? { force } : {})
  })
  const runtimeId = responseRuntimeId(response)
  if (response.ok && runtimeId && client.connectionEpoch === epoch) {
    probedConnections.set(client, { epoch, runtimeId })
  }
  return response
}

/** Pin capability-shaped requests to the probed connection; clients reconnect internally, and probes outside this wrapper provide no proof, so re-probe stale/missing evidence. */
async function callPinnedToRuntime(
  client: RuntimeClient,
  method: string,
  params: unknown,
  timeoutMs: number | undefined,
  expectedEnvironmentRuntimeId: string | undefined,
  forceStatusProbe?: true,
  callOptions?: { signal?: AbortSignal; onDispatched?: () => void; responseTimeoutMs?: number }
): Promise<RuntimeRpcResponse<unknown>> {
  if (method === 'status.get') {
    return probeRuntimeStatus(client, params, timeoutMs, forceStatusProbe, callOptions?.signal)
  }
  if (expectedEnvironmentRuntimeId === undefined) {
    return client.call(method, params, {
      timeoutMs,
      ...(callOptions?.responseTimeoutMs !== undefined
        ? { responseTimeoutMs: callOptions.responseTimeoutMs }
        : {}),
      signal: callOptions?.signal,
      onDispatched: callOptions?.onDispatched
    })
  }
  if (probedConnections.get(client)?.epoch !== client.connectionEpoch) {
    await probeRuntimeStatus(client, undefined, timeoutMs, undefined, callOptions?.signal)
  }
  const probed = probedConnections.get(client)
  if (probed?.runtimeId !== expectedEnvironmentRuntimeId) {
    throw new RuntimeConnectionChangedBeforeSendError(RUNTIME_CONNECTION_CHANGED_MESSAGE)
  }
  return client.call(method, params, {
    timeoutMs,
    ...(callOptions?.responseTimeoutMs !== undefined
      ? { responseTimeoutMs: callOptions.responseTimeoutMs }
      : {}),
    signal: callOptions?.signal,
    expectedConnectionEpoch: probed.epoch,
    onDispatched: callOptions?.onDispatched
  })
}

type EnvironmentCallOptions = {
  signal?: AbortSignal
  onDispatched?: () => void
  responseTimeoutMs?: number
  chatImage?: boolean
}

type EnvironmentCallTail = [
  timeoutMs?: number,
  expectedEnvironmentPairingRevision?: number,
  expectedEnvironmentRuntimeId?: string,
  forceStatusProbe?: true,
  callOptions?: EnvironmentCallOptions
]

export async function callEnvironmentEnvelope<Method extends TypedReplyMethod>(
  selector: string,
  method: Method,
  ...rest: ParamsThen<RpcSendParams<Method>, EnvironmentCallTail>
): Promise<RuntimeRpcResponse<RpcResultByMethod[Method]>>
export async function callEnvironmentEnvelope<TResult = unknown, Method extends string = string>(
  selector: string,
  method: UntypedReplyMethod<Method, string>,
  params?: unknown,
  ...rest: EnvironmentCallTail
): Promise<RuntimeRpcResponse<TResult>>
export async function callEnvironmentEnvelope<TResult = unknown>(
  selector: string,
  method: string,
  params?: unknown,
  timeoutMs?: number,
  expectedEnvironmentPairingRevision?: number,
  expectedEnvironmentRuntimeId?: string,
  forceStatusProbe?: true,
  callOptions?: EnvironmentCallOptions
): Promise<RuntimeRpcResponse<TResult>> {
  const environment = resolveEnvironment(selector)
  const assertPairing = () => assertEnvironmentPairing(selector, expectedEnvironmentPairingRevision)
  assertPairing()
  if (manuallyDisconnectedEnvironmentIds.has(environment.id)) {
    return manuallyDisconnectedResponse(environment, { requestSent: false })
  }
  const response = await runtimeCallQueuePool.enqueue(
    environment.id,
    method,
    () => {
      assertPairing()
      if (manuallyDisconnectedEnvironmentIds.has(environment.id)) {
        return Promise.resolve(manuallyDisconnectedResponse(environment, { requestSent: false }))
      }
      return callPinnedToRuntime(
        getClientForEnvironment(environment),
        method,
        params,
        timeoutMs,
        expectedEnvironmentRuntimeId,
        forceStatusProbe,
        callOptions
      )
    },
    0,
    callOptions?.signal,
    params,
    callOptions?.chatImage
  )
  if (manuallyDisconnectedEnvironmentIds.has(environment.id)) {
    return manuallyDisconnectedResponse(environment)
  }
  updateEnvironmentFromResponse(environment, response)
  return response as RuntimeRpcResponse<TResult>
}

export async function callRuntimeResult<Method extends TypedReplyMethod>(
  method: Method,
  ...rest: ParamsThen<
    RpcSendParams<Method>,
    [timeoutMs?: number, responseTimeoutMs?: number, beforeSend?: () => void]
  >
): Promise<RpcResultByMethod[Method]>
export async function callRuntimeResult<TResult, Method extends string = string>(
  method: UntypedReplyMethod<Method, string>,
  params?: unknown,
  timeoutMs?: number,
  responseTimeoutMs?: number,
  beforeSend?: () => void
): Promise<TResult>
export async function callRuntimeResult<TResult>(
  method: string,
  params?: unknown,
  timeoutMs?: number,
  responseTimeoutMs?: number,
  beforeSend?: () => void
): Promise<TResult> {
  return unwrapRuntimeRpcResult(
    await callRuntimeEnvelope<TResult>(method, params, timeoutMs, responseTimeoutMs, beforeSend)
  )
}

type OwnedResult<TResult> = { result: TResult; hostId: ExecutionHostId; environmentId: string }

export async function callRuntimeResultWithOwner<Method extends TypedReplyMethod>(
  method: Method,
  ...rest: ParamsThen<RpcSendParams<Method>, [timeoutMs?: number]>
): Promise<OwnedResult<RpcResultByMethod[Method]>>
export async function callRuntimeResultWithOwner<TResult, Method extends string = string>(
  method: UntypedReplyMethod<Method, string>,
  params?: unknown,
  timeoutMs?: number
): Promise<OwnedResult<TResult>>
export async function callRuntimeResultWithOwner<TResult>(
  method: string,
  params?: unknown,
  timeoutMs?: number
): Promise<OwnedResult<TResult>> {
  const environmentId = requireActiveEnvironment().id
  const result = await callRuntimeResult<TResult>(method, params, timeoutMs)
  return { result, hostId: toRuntimeExecutionHostId(environmentId), environmentId }
}

export function withRuntimeRepoOwner(repo: Repo, hostId: ExecutionHostId): Repo {
  return { ...repo, executionHostId: hostId }
}

export function withRuntimeRepoMutationOwner(
  result: { repo: Repo } | { error: string },
  hostId: ExecutionHostId
): { repo: Repo } | { error: string } {
  return 'repo' in result ? { ...result, repo: withRuntimeRepoOwner(result.repo, hostId) } : result
}

export function withRuntimeWorktreeOwner<T extends Worktree>(
  worktree: T,
  hostId: ExecutionHostId
): T {
  const runtimeOwner = parseExecutionHostId(hostId)
  if (runtimeOwner?.kind !== 'runtime') {
    return worktree
  }
  return { ...worktree, runtimeOwnerEnvironmentId: runtimeOwner.environmentId }
}

export async function getRemoteRuntimeStatus(): Promise<RuntimeStatus> {
  return callRuntimeResult<Extract<RpcResultByMethod['status.get'], RuntimeStatus>>(
    'status.get',
    undefined,
    15_000
  )
}

export function pinnedWebSubscriptionOptions(
  selector: string,
  expectedRevision?: number,
  expectedRuntimeId?: string
): Pick<WebRuntimeSubscribeOptions, 'expectedEnvironmentRuntimeId' | 'beforeSend'> {
  return expectedRuntimeId === undefined
    ? {}
    : {
        expectedEnvironmentRuntimeId: expectedRuntimeId,
        beforeSend: () => {
          assertEnvironmentPairing(selector, expectedRevision)
          if (manuallyDisconnectedEnvironmentIds.has(resolveEnvironment(selector).id)) {
            throw new Error('runtime_manually_disconnected')
          }
        }
      }
}

export const callWebRuntimeEnvironment: PreloadApi['runtimeEnvironments']['call'] = ({
  selector,
  method,
  params,
  timeoutMs,
  responseTimeoutMs,
  chatImage,
  expectedEnvironmentPairingRevision,
  expectedEnvironmentRuntimeId
}) =>
  callEnvironmentEnvelope(
    selector,
    method,
    params,
    timeoutMs,
    expectedEnvironmentPairingRevision,
    expectedEnvironmentRuntimeId,
    undefined,
    { responseTimeoutMs, chatImage }
  )

export const getWebRuntimeStatus: PreloadApi['runtimeEnvironments']['getStatus'] = ({
  selector,
  timeoutMs,
  observeOnly,
  force
}) =>
  observeOnly
    ? observeWebRuntimeStatus(selector, timeoutMs, force)
    : callEnvironmentEnvelope<Extract<RpcResultByMethod['status.get'], RuntimeStatus>>(
        selector,
        'status.get',
        undefined,
        timeoutMs,
        undefined,
        undefined,
        force
      )
