import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import type { ProviderRelaySpawnSpec } from '../daemon/protocol/daemon-provider-relay-protocol'

type PreparedLaunch = {
  client: DaemonClient
  latest: DaemonClient | null
  instance: string | undefined
  generation: number | null | undefined
  current: () => Promise<DaemonClient | null>
  currentRoute: () => boolean
  restarting: () => boolean
  fence?: ProviderRelaySpawnSpec['spawnFence']
}

const changed = () => new Error('Terminal service changed during agent startup. Try again.')

/** The ready path must not yield between its final checks and dispatch. */
export function preparedRelayNoWrite(p: PreparedLaunch): Promise<'no-control-socket'> | null {
  if (p.restarting() || !p.currentRoute() || !p.instance) {
    throw changed()
  }
  if (
    p.latest === p.client &&
    p.client.getDaemonIdentity()?.launchNonce === p.instance &&
    p.client.getAuthenticatedConnectionGeneration?.() === p.generation
  ) {
    return null
  }
  return disconnected(p)
}

async function disconnected(p: PreparedLaunch): Promise<'no-control-socket'> {
  const current = p.latest ?? (await p.current())
  if (current !== p.client) {
    throw changed()
  }
  assertPreparedRelayDisconnected(p)
  return 'no-control-socket'
}

export function assertPreparedRelayDisconnected(p: PreparedLaunch): void {
  if (
    p.restarting() ||
    !p.currentRoute() ||
    p.client.isConnected() ||
    p.client.getDaemonIdentity() !== null ||
    p.client.getLastHelloDaemonIdentity()?.launchNonce !== p.instance ||
    typeof p.generation !== 'number' ||
    p.client.getLastAuthenticatedConnectionGeneration() !== p.generation ||
    (p.fence && (p.fence.instance !== p.instance || p.fence.deadlineAtMs <= Date.now()))
  ) {
    throw changed()
  }
}
