import { createOutOfProcessLauncher } from '../launch/daemon-out-of-process-launcher'
import { isDaemonRestartInFlight } from '../providers/lifecycle/daemon-restart-state'
import { isHostUninstallFenced } from '../../startup/quit/host-shutdown-state'
import { relayRuntimeDirFor } from '../endpoint/publication/daemon-runtime-dir'
import { probeDaemonSocket } from '../launch/daemon-launch-paths'
import { launchRelayDaemon, openRelayClient, relayLaunchPolicy } from './lazy-relay-launch'
import type { DaemonLauncher, DaemonProcessHandle } from '../launch/daemon-spawner'
import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import { discoverRelayDaemonVersions } from '../providers/routing/daemon-legacy-adapters'
import { createLegacyClientRetirementMonitor } from '../providers/routing/daemon-legacy-idle-retirement'
import type { DaemonClient } from '../transport/client/daemon-client'
import { killAllLazyRelayDaemons } from './lazy-relay-daemon-shutdown'

let activeRuntimeDir: string | null = null
const adoptedClients = new Map<number, DaemonClient>()
let cachedHandle: DaemonProcessHandle | null = null
let inFlightEnsure: Promise<DaemonClient | null> | null = null
let inFlightRuntimeDir: string | null = null
let inFlightAdopt: Promise<DaemonClient[]> | null = null
let inFlightAdoptRuntimeDir: string | null = null
let currentAdoptIncomplete = false
export const isCurrentRelayAdoptionIncomplete = (): boolean => currentAdoptIncomplete
let launchController: AbortController | undefined
let lastAdoptIncomplete = false
export const isLazyRelayAdoptionIncomplete = (): boolean => lastAdoptIncomplete
export const pendingLazyRelayLaunch = () => inFlightEnsure
let shutdownEpoch = 0
let currentEnsureEpoch = 0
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
  protocolVersion: number,
  epoch: number,
  ensureEpoch: number
): Promise<{ client: DaemonClient; owned: boolean } | null> {
  const isStale = (): boolean =>
    epoch !== shutdownEpoch ||
    isHostUninstallFenced() ||
    (protocolVersion === PROTOCOL_VERSION && ensureEpoch !== currentEnsureEpoch)
  const client = await openRelayClient(relayRuntimeDir, protocolVersion)
  if (!client || isStale()) {
    client?.disconnect()
    return null
  }
  resetClientsForRuntimeDir(relayRuntimeDir)
  const previous = adoptedClients.get(protocolVersion)
  if (previous) {
    if (previous.isConnected()) {
      client.disconnect()
      return { client: previous, owned: false }
    }
    dropClient(previous)
  }
  attachClientLifecycle(client, relayRuntimeDir)
  adoptedClients.set(protocolVersion, client)
  if (protocolVersion < PROTOCOL_VERSION) {
    void legacyRetirement.check(client)
  }
  return { client, owned: true }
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
  const ensureEpoch = currentEnsureEpoch
  const adoptPromise = (async (): Promise<DaemonClient[]> => {
    const existing = connectedAdoptedClients(relayRuntimeDir)
    const connectedVersions = new Set(existing.map((client) => client.protocolVersion))
    const { versions, unreachable, currentUnreachable } = await discoverRelayDaemonVersions(
      relayRuntimeDir,
      connectedVersions,
      PROTOCOL_VERSION,
      probeDaemonSocket
    )
    if (epoch !== shutdownEpoch) {
      return []
    }
    const results = await Promise.all(
      versions.map((v) => connectRelayClient(relayRuntimeDir, v, epoch, ensureEpoch))
    )
    if (epoch !== shutdownEpoch) {
      return []
    }
    const finalClients = connectedAdoptedClients(relayRuntimeDir)
    const finalVersions = new Set(finalClients.map((c) => c.protocolVersion))
    const dropped = [...connectedVersions].some((v) => !finalVersions.has(v))
    currentAdoptIncomplete =
      currentUnreachable ||
      ((connectedVersions.has(PROTOCOL_VERSION) || versions.includes(PROTOCOL_VERSION)) &&
        !finalVersions.has(PROTOCOL_VERSION))
    lastAdoptIncomplete = unreachable || results.includes(null) || dropped
    return finalClients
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
  launcherFactory?: (relayDir: string) => DaemonLauncher
): Promise<DaemonClient | null> {
  if (
    !primaryRuntimeDir ||
    !isLazyRelayPlatform() ||
    isHostUninstallFenced() ||
    isDaemonRestartInFlight()
  ) {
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
  const ensureEpoch = currentEnsureEpoch
  const isCanceled = (): boolean =>
    epoch !== shutdownEpoch || ensureEpoch !== currentEnsureEpoch || isHostUninstallFenced()
  const retireCanceledLaunch = async (handle: DaemonProcessHandle) => {
    const owned = !handle.adopted && !handle.inheritedSessions
    if (owned && epoch !== shutdownEpoch && lastShutdownKillDaemon) {
      await handle.shutdown().catch(() => {})
    }
  }
  const controller = new AbortController()
  launchController = controller
  const ensurePromise: Promise<DaemonClient | null> = (async (): Promise<DaemonClient | null> => {
    try {
      const launcher =
        launcherFactory?.(relayRuntimeDir) ??
        createOutOfProcessLauncher(relayRuntimeDir, relayLaunchPolicy(isCanceled))
      const handle = await launchRelayDaemon(
        relayRuntimeDir,
        controller.signal,
        isCanceled,
        launcher
      )
      if (!handle) {
        return null
      }
      if (isCanceled()) {
        handle.releaseAdoptionLease?.()
        await retireCanceledLaunch(handle)
        return null
      }
      cachedHandle = handle
      const connected = await connectRelayClient(
        relayRuntimeDir,
        PROTOCOL_VERSION,
        epoch,
        ensureEpoch
      )
      handle.releaseAdoptionLease?.()
      if (isCanceled()) {
        if (cachedHandle === handle) {
          cachedHandle = null
        }
        if (connected?.owned) {
          dropClient(connected.client)
          connected.client.disconnect()
        }
        await retireCanceledLaunch(handle)
        return null
      }
      // Keep the handle even when the connect failed: a kill-on-shutdown must still reach this daemon.
      return connected?.client ?? null
    } catch (error) {
      console.warn('[daemon] failed to launch lazy provider-relay daemon:', error)
      return null
    }
  })().finally(() => {
    if (inFlightEnsure === ensurePromise) {
      launchController = undefined
      inFlightEnsure = null
      inFlightRuntimeDir = null
    }
  })
  inFlightEnsure = ensurePromise
  inFlightRuntimeDir = relayRuntimeDir
  return ensurePromise
}

export const currentLazyRelayClient = () => adoptedClients.get(PROTOCOL_VERSION)

export const lazyRelayHostClients = () => [...adoptedClients.values()]

// Release only the captured host. A natural disconnect may already have dropped it.
export function releaseCurrentLazyRelayClient(client: DaemonClient | undefined): void {
  const current = currentLazyRelayClient()
  if (current && current !== client) {
    return
  }
  launchController?.abort()
  currentEnsureEpoch += 1
  adoptedClients.delete(PROTOCOL_VERSION)
  client?.disconnect()
  cachedHandle?.releaseAdoptionLease?.()
  cachedHandle = null
  inFlightEnsure = null
  inFlightRuntimeDir = null
}

/** Disconnects all clients to lazy relay daemons without killing live relays on ordinary quit;
 *  returns the current-protocol client it disconnected. */
export async function shutdownLazyRelayClient(options?: {
  killDaemon?: boolean
  primaryRuntimeDir?: string | null
}): Promise<DaemonClient | null> {
  shutdownEpoch += 1
  launchController?.abort()
  currentEnsureEpoch += 1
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
  currentAdoptIncomplete = false
  lastAdoptIncomplete = false
  for (const [, client] of clients) {
    client.disconnect()
  }
  handle?.releaseAdoptionLease?.()
  if (options?.killDaemon) {
    await killAllLazyRelayDaemons({ handle, runtimeDir, clients })
  }
  return currentClient
}
