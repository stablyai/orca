import type { RuntimeClient } from '../client'
import { openLocalRuntimeStream } from './local-runtime-stream'
import { relayedWslRouteFor } from './relayed-wsl-route-id'
import type { RuntimeStream, RuntimeStreamCallbacks } from './runtime-stream-types'
import { RuntimeClientError } from './types'

/** Opens a streaming RPC on whichever runtime `client` targets: the local socket or a paired host. */
export async function openRuntimeStream(
  client: RuntimeClient,
  method: string,
  params: unknown,
  callbacks: RuntimeStreamCallbacks,
  /** Abandons the connect: a person cancelled before the stream opened. */
  signal?: AbortSignal
): Promise<RuntimeStream> {
  // The status read reaches the same runtime first, so an offline or incompatible one fails as usual.
  if (!client.isRemote) {
    await client.getCliStatus()
    signal?.throwIfAborted()
    return await openLocalRuntimeStream(
      client.userDataPath,
      client.runtimeSourceFence,
      method,
      params,
      callbacks
    )
  }
  await client.call('status.get', undefined, signal ? { signal } : undefined)
  if (relayedWslRouteFor(client.environmentSelector)) {
    throw new RuntimeClientError(
      'unsupported_environment',
      'Live streams cannot reach a WSL host relayed through another machine yet. Pair with the WSL host directly.'
    )
  }
  const connection = await client.resolveRemote()
  if (!connection) {
    throw new RuntimeClientError('runtime_unavailable', 'No paired Orca host was found.')
  }
  const { openRemoteRuntimeStream } = await import('./remote-runtime-stream.js')
  return await openRemoteRuntimeStream(
    connection,
    method,
    params,
    callbacks,
    signal,
    async (m, p, timeoutMs) =>
      (await client.call<unknown>(m, p, timeoutMs === undefined ? undefined : { timeoutMs })).result
  )
}
