import { mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { DaemonClient } from '../transport/client/daemon-client'
import type { DaemonLaunchPolicy } from '../launch/daemon-spawner-types'
import { isDaemonRestartInFlight } from '../providers/lifecycle/daemon-restart-state'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath,
  launchAtResolvedSocket,
  type DaemonLauncher,
  type DaemonProcessHandle
} from '../launch/daemon-spawner'

export function relayLaunchPolicy(isCanceled: () => boolean): DaemonLaunchPolicy {
  return {
    isRestartInFlight: () => isDaemonRestartInFlight() || isCanceled(),
    macosLoginSessionWatch: process.platform === 'darwin',
    disableRustDaemon: true,
    macLaunchdLabelSuffix: 'relay',
    entryFileName: 'daemon-relay-entry.js'
  }
}

export async function launchRelayDaemon(
  relayRuntimeDir: string,
  signal: AbortSignal,
  isCanceled: () => boolean,
  launcher: DaemonLauncher
): Promise<DaemonProcessHandle | null> {
  const socketPath = getDaemonSocketPath(relayRuntimeDir)
  const tokenPath = getDaemonTokenPath(relayRuntimeDir)
  const pidPath = getDaemonPidPath(relayRuntimeDir)
  await mkdir(relayRuntimeDir, { recursive: true, mode: 0o700 })
  await mkdir(dirname(socketPath), { recursive: true, mode: 0o700 })
  if (isCanceled() || isDaemonRestartInFlight()) {
    return null
  }
  return launchAtResolvedSocket(relayRuntimeDir, socketPath, (resolved) =>
    launcher({ socketPath: resolved, tokenPath, pidPath, signal })
  )
}

const RELAY_CONNECT_TIMEOUT_MS = 5_000

export async function openRelayClient(
  relayRuntimeDir: string,
  protocolVersion: number
): Promise<DaemonClient | null> {
  const socketPath = getDaemonSocketPath(relayRuntimeDir, protocolVersion)
  const tokenPath = getDaemonTokenPath(relayRuntimeDir, protocolVersion)
  const client = new DaemonClient({ socketPath, tokenPath, protocolVersion })
  try {
    await client.ensureConnectedWithin(RELAY_CONNECT_TIMEOUT_MS)
    if (!client.getDaemonIdentity()?.providerRelay) {
      client.disconnect()
      return null
    }
    return client
  } catch {
    client.disconnect()
    return null
  }
}
