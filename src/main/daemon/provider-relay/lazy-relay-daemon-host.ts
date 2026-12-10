import { mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { relayRuntimeDirFor } from '../endpoint/publication/daemon-runtime-dir'
import { probeDaemonSocket } from '../launch/daemon-launch-paths'
import { createOutOfProcessLauncher } from '../launch/daemon-out-of-process-launcher'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath,
  type DaemonLauncher,
  type DaemonProcessHandle
} from '../launch/daemon-spawner'
import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import { discoverLegacyDaemonEndpoints } from '../providers/routing/daemon-legacy-adapters'
import { createLegacyClientRetirementMonitor } from '../providers/routing/daemon-legacy-idle-retirement'
import { DaemonClient } from '../transport/client/daemon-client'

const RELAY_CONNECT_TIMEOUT_MS = 5_000

let activeRuntimeDir: string | null = null
const adoptedClients = new Map<number, DaemonClient>()
let cachedHandle: DaemonProcessHandle | null = null
let inFlightEnsure: Promise<DaemonClient | null> | null = null
let inFlightRuntimeDir: string | null = null
let inFlightAdopt: Promise<DaemonClient[]> | null = null
let inFlightAdoptRuntimeDir: string | null = null
let lastAdoptIncomplete = false
export const isLazyRelayAdoptionIncomplete = (): boolean => lastAdoptIncomplete
let shutdownEpoch = 0
let lastShutdownKillDaemon = false

const createLegacyRetirementMonitor = () =>
  createLegacyClientRetirementMonitor({
    isActive: (client) => adoptedClients.get(client.protocolVersion) === client,
    onRetired: (client) => dropClient(client)
  })

let legacyRetirement = createLegacyRetirementMonitor()

export { relayRuntimeDirFor }

function isLazyRelayPlatform(): boolean {
  return process.platform === 'darwin' || process.platform === 'linux'
}

function dropClient(client: DaemonClient): void {
  legacyRetirement.forget(client)
  if (adoptedClients.get(client.protocolVersion) === client) {
    adoptedClients.delete(client.protocolVersion)
  }
}

function resetClientsForRuntimeDir(relayRuntimeDir: string): void {
  if (activeRuntimeDir === relayRuntimeDir) {
    return
  }
  if (activeRuntimeDir !== null) {
    legacyRetirement.dispose()
    legacyRetirement = createLegacyRetirementMonitor()
    for (const client of adoptedClients.values()) {
      client.disconnect()
    }
    adoptedClients.clear()
    cachedHandle?.releaseAdoptionLease?.()
    cachedHandle = null
  }
  activeRuntimeDir = relayRuntimeDir
}

function connectedAdoptedClients(relayRuntimeDir: string): DaemonClient[] {
  if (activeRuntimeDir !== relayRuntimeDir) {
    return []
  }
  const connected: DaemonClient[] = []
  for (const [, client] of adoptedClients.entries()) {
    if (client.isConnected()) {
      connected.push(client)
    } else {
      dropClient(client)
    }
  }
  return connected.sort((a, b) => b.protocolVersion - a.protocolVersion)
}

function attachClientLifecycle(client: DaemonClient, relayRuntimeDir: string): void {
  client.onDisconnected(() => {
    if (activeRuntimeDir === relayRuntimeDir) {
      dropClient(client)
    }
  })
}

async function connectRelayClient(
  relayRuntimeDir: string,
  protocolVersion = PROTOCOL_VERSION,
  epoch = shutdownEpoch
): Promise<DaemonClient | null> {
  const socketPath = getDaemonSocketPath(relayRuntimeDir, protocolVersion)
  const tokenPath = getDaemonTokenPath(relayRuntimeDir, protocolVersion)
  const client = new DaemonClient({ socketPath, tokenPath, protocolVersion })
  try {
    await client.ensureConnectedWithin(RELAY_CONNECT_TIMEOUT_MS)
    if (epoch !== shutdownEpoch || !client.getDaemonIdentity()?.providerRelay) {
      client.disconnect()
      return null
    }
    resetClientsForRuntimeDir(relayRuntimeDir)
    const previous = adoptedClients.get(protocolVersion)
    if (previous && previous !== client) {
      if (previous.isConnected()) {
        client.disconnect()
        return previous
      }
      dropClient(previous)
    }
    attachClientLifecycle(client, relayRuntimeDir)
    adoptedClients.set(protocolVersion, client)
    if (protocolVersion < PROTOCOL_VERSION) {
      void legacyRetirement.check(client)
    }
    return client
  } catch {
    client.disconnect()
    return null
  }
}

async function killAdoptedRelayDaemon(
  relayRuntimeDir: string,
  protocolVersion = PROTOCOL_VERSION
): Promise<void> {
  const socketPath = getDaemonSocketPath(relayRuntimeDir, protocolVersion)
  const tokenPath = getDaemonTokenPath(relayRuntimeDir, protocolVersion)
  const client = new DaemonClient({ socketPath, tokenPath, protocolVersion })
  try {
    await client.ensureConnectedWithin(1_500)
    await client.request('shutdown', { killSessions: true }, 2_000)
  } catch {
    // Already exited or unreachable; never unlink canonical endpoints on shutdown.
  } finally {
    client.disconnect()
  }
}

/**
 * Adopts every already-running dedicated Node relay daemon in `<runtimeDir>/relay` across the
 * current and previous protocol versions without spawning one. Older generations are monitored
 * and retired once drained.
 */
export async function adoptExistingLazyRelayClients(
  primaryRuntimeDir: string | null
): Promise<DaemonClient[]> {
  if (!primaryRuntimeDir || !isLazyRelayPlatform()) {
    return []
  }
  const relayRuntimeDir = relayRuntimeDirFor(primaryRuntimeDir)
  if (inFlightAdopt && inFlightAdoptRuntimeDir === relayRuntimeDir) {
    return inFlightAdopt
  }
  const epoch = shutdownEpoch
  const adoptPromise = (async (): Promise<DaemonClient[]> => {
    const existing = connectedAdoptedClients(relayRuntimeDir)
    const connectedVersions = new Set(existing.map((client) => client.protocolVersion))
    const versionsToConnect: number[] = []
    if (
      !connectedVersions.has(PROTOCOL_VERSION) &&
      (await probeDaemonSocket(getDaemonSocketPath(relayRuntimeDir, PROTOCOL_VERSION)))
    ) {
      versionsToConnect.push(PROTOCOL_VERSION)
    }
    const legacyEndpoints = await discoverLegacyDaemonEndpoints(relayRuntimeDir, {
      skipVersions: connectedVersions
    })
    for (const endpoint of legacyEndpoints) {
      versionsToConnect.push(endpoint.protocolVersion)
    }
    if (epoch !== shutdownEpoch) {
      return []
    }
    const results = await Promise.all(
      versionsToConnect.map((v) => connectRelayClient(relayRuntimeDir, v, epoch))
    )
    if (epoch !== shutdownEpoch) {
      return []
    }
    lastAdoptIncomplete = results.includes(null)
    return connectedAdoptedClients(relayRuntimeDir)
  })().finally(() => {
    if (inFlightAdopt === adoptPromise) {
      inFlightAdopt = null
      inFlightAdoptRuntimeDir = null
    }
  })
  inFlightAdopt = adoptPromise
  inFlightAdoptRuntimeDir = relayRuntimeDir
  return adoptPromise
}

/**
 * Lazily launches (or adopts) a dedicated Node relay daemon in `<runtimeDir>/relay` when the
 * primary PTY host is Rust `orca-terminal-host` and does not host provider relays / tool fronts.
 * Terminal-only users never spawn this process; chat/bot users get full restart continuity.
 */
export async function ensureLazyRelayClient(
  primaryRuntimeDir: string | null,
  launcherFactory: (relayDir: string) => DaemonLauncher = (relayDir) =>
    createOutOfProcessLauncher(relayDir, {
      macosLoginSessionWatch: process.platform === 'darwin',
      disableRustDaemon: true,
      macLaunchdLabelSuffix: 'relay',
      entryFileName: 'daemon-relay-entry.js'
    })
): Promise<DaemonClient | null> {
  if (!primaryRuntimeDir || !isLazyRelayPlatform()) {
    return null
  }
  const relayRuntimeDir = relayRuntimeDirFor(primaryRuntimeDir)
  const cachedCurrent =
    activeRuntimeDir === relayRuntimeDir ? adoptedClients.get(PROTOCOL_VERSION) : undefined
  if (cachedCurrent?.isConnected()) {
    return cachedCurrent
  }
  if (inFlightEnsure && inFlightRuntimeDir === relayRuntimeDir) {
    return inFlightEnsure
  }
  const epoch = shutdownEpoch
  const ensurePromise: Promise<DaemonClient | null> = (async (): Promise<DaemonClient | null> => {
    try {
      const socketPath = getDaemonSocketPath(relayRuntimeDir)
      const tokenPath = getDaemonTokenPath(relayRuntimeDir)
      const pidPath = getDaemonPidPath(relayRuntimeDir)
      await mkdir(relayRuntimeDir, { recursive: true, mode: 0o700 })
      await mkdir(dirname(socketPath), { recursive: true, mode: 0o700 })
      if (epoch !== shutdownEpoch) {
        return null
      }
      const launcher = launcherFactory(relayRuntimeDir)
      const handle = await launcher(socketPath, tokenPath, pidPath)
      if (epoch !== shutdownEpoch) {
        handle.releaseAdoptionLease?.()
        if (lastShutdownKillDaemon) {
          await handle.shutdown().catch(() => {})
        }
        return null
      }
      cachedHandle = handle
      const client = await connectRelayClient(relayRuntimeDir, PROTOCOL_VERSION, epoch)
      handle.releaseAdoptionLease?.()
      if (epoch !== shutdownEpoch) {
        if (cachedHandle === handle) {
          cachedHandle = null
        }
        if (lastShutdownKillDaemon) {
          await handle.shutdown().catch(() => {})
        }
        return null
      }
      // Keep the handle even when the connect failed: a kill-on-shutdown must still reach this daemon.
      return client
    } catch (error) {
      console.warn('[daemon] failed to launch lazy provider-relay daemon:', error)
      return null
    }
  })().finally(() => {
    if (inFlightEnsure === ensurePromise) {
      inFlightEnsure = null
      inFlightRuntimeDir = null
    }
  })
  inFlightEnsure = ensurePromise
  inFlightRuntimeDir = relayRuntimeDir
  return ensurePromise
}

/** Disconnects all clients to lazy relay daemons without killing live relays on ordinary quit;
 *  returns the current-protocol client it disconnected. */
export async function shutdownLazyRelayClient(options?: {
  killDaemon?: boolean
  primaryRuntimeDir?: string | null
}): Promise<DaemonClient | null> {
  shutdownEpoch += 1
  lastShutdownKillDaemon = Boolean(options?.killDaemon)
  const clients = [...adoptedClients.entries()]
  const currentClient = adoptedClients.get(PROTOCOL_VERSION) ?? null
  const handle = cachedHandle
  // Platforms that never launch a relay daemon have no cold one to find; skip their endpoint probes.
  const runtimeDir =
    activeRuntimeDir ??
    (options?.primaryRuntimeDir && isLazyRelayPlatform()
      ? relayRuntimeDirFor(options.primaryRuntimeDir)
      : null)
  legacyRetirement.dispose()
  legacyRetirement = createLegacyRetirementMonitor()
  adoptedClients.clear()
  cachedHandle = null
  activeRuntimeDir = null
  inFlightEnsure = inFlightRuntimeDir = null
  inFlightAdopt = inFlightAdoptRuntimeDir = null
  lastAdoptIncomplete = false
  for (const [, client] of clients) {
    client.disconnect()
  }
  handle?.releaseAdoptionLease?.()
  if (options?.killDaemon) {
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
  return currentClient
}
