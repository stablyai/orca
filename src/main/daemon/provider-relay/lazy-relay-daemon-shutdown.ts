import { probeDaemonSocket } from '../launch/daemon-launch-paths'
import {
  getDaemonSocketPath,
  getDaemonTokenPath,
  type DaemonProcessHandle
} from '../launch/daemon-spawner'
import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import { discoverLegacyDaemonEndpoints } from '../providers/routing/daemon-legacy-adapters'
import { DaemonClient } from '../transport/client/daemon-client'

async function killAdoptedRelayDaemon(
  relayRuntimeDir: string,
  protocolVersion = PROTOCOL_VERSION
): Promise<void> {
  const client = new DaemonClient({
    socketPath: getDaemonSocketPath(relayRuntimeDir, protocolVersion),
    tokenPath: getDaemonTokenPath(relayRuntimeDir, protocolVersion),
    protocolVersion
  })
  try {
    await client.ensureConnectedWithin(1_500)
    await client.request('shutdown', { killSessions: true }, 2_000)
  } catch {
    // Already exited or unreachable; never unlink canonical endpoints on shutdown.
  } finally {
    client.disconnect()
  }
}

/** Kills the current and all discovered legacy lazy-relay daemons during full shutdown. */
export async function killAllLazyRelayDaemons(args: {
  handle: DaemonProcessHandle | null
  runtimeDir: string | null
  clients: readonly [number, DaemonClient][]
}): Promise<void> {
  const { handle, runtimeDir, clients } = args
  const kills: Promise<void>[] = []
  if (handle) {
    kills.push(handle.shutdown().catch(() => {}))
  } else if (
    runtimeDir &&
    (await probeDaemonSocket(getDaemonSocketPath(runtimeDir, PROTOCOL_VERSION)))
  ) {
    kills.push(killAdoptedRelayDaemon(runtimeDir, PROTOCOL_VERSION))
  }
  if (runtimeDir) {
    const legacyVersions = new Set(
      clients.map(([version]) => version).filter((version) => version !== PROTOCOL_VERSION)
    )
    for (const endpoint of await discoverLegacyDaemonEndpoints(runtimeDir, {
      skipVersions: legacyVersions
    })) {
      legacyVersions.add(endpoint.protocolVersion)
    }
    for (const version of legacyVersions) {
      kills.push(killAdoptedRelayDaemon(runtimeDir, version))
    }
  }
  await Promise.all(kills)
}
