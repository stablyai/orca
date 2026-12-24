import { RuntimeConnectionChangedBeforeSendError } from '../../../runtime/rpc/calls/runtime-rpc-result'
import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { RUNTIME_CONNECTION_CHANGED_MESSAGE } from './web-runtime-request-registry'
import type { getClientForEnvironment } from './web-runtime-session'

type RuntimeClient = ReturnType<typeof getClientForEnvironment>

/** Per client & target (epochs restart with each client): the connection whose runtime last answered a status probe. */
const probedConnections = new WeakMap<object, Map<string, { epoch: number; runtimeId: string }>>()

function getProbedConnection(
  client: object,
  executionHost: string | undefined
): { epoch: number; runtimeId: string } | undefined {
  return probedConnections.get(client)?.get(executionHost ?? '')
}

function setProbedConnection(
  client: object,
  executionHost: string | undefined,
  entry: { epoch: number; runtimeId: string }
): void {
  let byTarget = probedConnections.get(client)
  if (!byTarget) {
    byTarget = new Map()
    probedConnections.set(client, byTarget)
  }
  byTarget.set(executionHost ?? '', entry)
}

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

async function probeRuntimeStatus(
  client: RuntimeClient,
  params: unknown,
  timeoutMs: number | undefined,
  force?: true,
  signal?: AbortSignal,
  executionHost?: string,
  idlePassive?: boolean
): Promise<RuntimeRpcResponse<unknown>> {
  const epoch = client.connectionEpoch
  const response = await client.call('status.get', params, {
    timeoutMs,
    signal,
    idlePassive,
    ...(force ? { force } : {}),
    ...(executionHost ? { executionHost } : {})
  })
  const runtimeId = responseRuntimeId(response)
  if (response.ok && runtimeId && client.connectionEpoch === epoch) {
    setProbedConnection(client, executionHost, { epoch, runtimeId })
  }
  return response
}

/** Pin capability-shaped requests to the probed connection; clients reconnect internally, and probes outside this wrapper provide no proof, so re-probe stale/missing evidence. */
export async function callPinnedToRuntime(
  client: RuntimeClient,
  method: string,
  params: unknown,
  timeoutMs: number | undefined,
  expectedEnvironmentRuntimeId: string | undefined,
  forceStatusProbe?: true,
  callOptions?: {
    signal?: AbortSignal
    onDispatched?: () => void
    responseTimeoutMs?: number
    executionHost?: string
    idlePassive?: boolean
  }
): Promise<RuntimeRpcResponse<unknown>> {
  const executionHost = callOptions?.executionHost
  if (method === 'status.get') {
    return probeRuntimeStatus(
      client,
      params,
      timeoutMs,
      forceStatusProbe,
      callOptions?.signal,
      executionHost,
      callOptions?.idlePassive
    )
  }
  if (expectedEnvironmentRuntimeId === undefined) {
    return client.call(method, params, {
      timeoutMs,
      ...(callOptions?.responseTimeoutMs !== undefined
        ? { responseTimeoutMs: callOptions.responseTimeoutMs }
        : {}),
      ...(executionHost ? { executionHost } : {}),
      signal: callOptions?.signal,
      idlePassive: callOptions?.idlePassive,
      onDispatched: callOptions?.onDispatched
    })
  }
  // Relayed targets can restart behind the same parent connection epoch, so always re-probe them.
  if (
    executionHost !== undefined ||
    getProbedConnection(client, executionHost)?.epoch !== client.connectionEpoch
  ) {
    const probe = await probeRuntimeStatus(
      client,
      undefined,
      timeoutMs,
      undefined,
      callOptions?.signal,
      executionHost,
      callOptions?.idlePassive
    )
    if (!probe.ok || !responseRuntimeId(probe)) {
      probedConnections.get(client)?.delete(executionHost ?? '')
      throw new RuntimeConnectionChangedBeforeSendError(RUNTIME_CONNECTION_CHANGED_MESSAGE)
    }
  }
  const probed = getProbedConnection(client, executionHost)
  if (
    probed?.runtimeId !== expectedEnvironmentRuntimeId ||
    probed.epoch !== client.connectionEpoch
  ) {
    throw new RuntimeConnectionChangedBeforeSendError(RUNTIME_CONNECTION_CHANGED_MESSAGE)
  }
  return client.call(method, params, {
    timeoutMs,
    ...(callOptions?.responseTimeoutMs !== undefined
      ? { responseTimeoutMs: callOptions.responseTimeoutMs }
      : {}),
    ...(executionHost ? { executionHost } : {}),
    signal: callOptions?.signal,
    idlePassive: callOptions?.idlePassive,
    expectedConnectionEpoch: probed.epoch,
    onDispatched: callOptions?.onDispatched
  })
}
