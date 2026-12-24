import type { Socket } from 'node:net'
import type { ConnectedDaemonClient } from './daemon-client-connections'
import type { DaemonRequestRouterOptions } from './daemon-request-router'
import type { ShutdownIfIdleRequest } from '../protocol/daemon-rpc-contract'
import { stopProviderRelaysForCompleteQuit } from '../provider-relay/provider-relay-close-state'

type ShutdownOptions = Pick<
  DaemonRequestRouterOptions,
  'connections' | 'admission' | 'host' | 'relays' | 'lifecycle' | 'log'
>

/** True when `clientId` is the sole authenticated client and no extra transports are attached. */
export function isSoleConnectedDaemonClient(
  connections: ShutdownOptions['connections'],
  clientId: string
): boolean {
  const client = connections.get(clientId)
  return client !== undefined && connections.size === 1 && connections.hasOnlyTransportsFor(client)
}

export function originalDaemonTransportStillConnected(
  connections: ShutdownOptions['connections'],
  client: ConnectedDaemonClient,
  stream: Socket | null
): boolean {
  return (
    stream !== null &&
    client.streamSocket === stream &&
    !stream.destroyed &&
    !client.controlSocket.destroyed &&
    connections.get(client.clientId) === client
  )
}

/** Live-handover admission fence: only the requesting client, no in-flight spawns, no relays. */
export function daemonIdleExceptSessions(options: ShutdownOptions, clientId: string): boolean {
  const client = options.connections.get(clientId)
  return (
    client !== undefined &&
    client.streamSocket !== null &&
    isSoleConnectedDaemonClient(options.connections, clientId) &&
    options.admission.inFlight === 0 &&
    options.relays.idle()
  )
}

/** A daemon still owning any terminal or chat agent never retires on request. */
export async function answerShutdownIfIdle(
  options: ShutdownOptions,
  clientId: string,
  request: ShutdownIfIdleRequest,
  sender?: Socket
): Promise<{ retiring: boolean }> {
  const client = options.connections.get(clientId)
  if (sender && client?.controlSocket !== sender) {
    return { retiring: false }
  }
  const stream = client?.streamSocket ?? null
  if (
    request.payload?.stopProviderRelays === true &&
    stream &&
    isSoleConnectedDaemonClient(options.connections, clientId) &&
    options.admission.inFlight === 0 &&
    options.host.listSessions().length === 0
  ) {
    await stopProviderRelaysForCompleteQuit(options.relays)
  }
  const retiring =
    client !== undefined &&
    originalDaemonTransportStillConnected(options.connections, client, stream) &&
    daemonIdleExceptSessions(options, clientId) &&
    options.host.listSessions().length === 0
  if (retiring) {
    options.lifecycle.retireAfterIdleReply(clientId, request.id, client.controlSocket)
  }
  return { retiring }
}

export async function answerShutdown(
  options: ShutdownOptions,
  clientId: string,
  requestId: string,
  killSessions: boolean
): Promise<Record<string, never>> {
  options.log.log('shutdown', {
    reason: 'rpc',
    killSessions: killSessions === true
  })
  const serverClose = options.lifecycle.beginOrdinaryShutdownFence()
  if (killSessions) {
    // Both finish before shutdown goes on, even when one of them fails.
    const disposed = await Promise.allSettled([options.host.dispose(), options.relays.dispose()])
    const failure = disposed.find((result) => result.status === 'rejected')
    if (failure) {
      const error: unknown = failure.reason
      options.log.log('shutdown-dispose-failed', {
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }
  const controlSocket = options.connections.get(clientId)?.controlSocket
  if (controlSocket) {
    options.lifecycle.deferRpcShutdownUntilReply(clientId, requestId, controlSocket, serverClose)
  } else {
    options.lifecycle.finishRpcShutdownWithoutReply(serverClose)
  }
  return {}
}
