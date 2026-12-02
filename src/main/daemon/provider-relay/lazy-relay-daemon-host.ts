import { access, mkdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { createOutOfProcessLauncher } from '../launch/daemon-out-of-process-launcher'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath,
  type DaemonLauncher,
  type DaemonProcessHandle
} from '../launch/daemon-spawner'
import { DaemonClient } from '../transport/client/daemon-client'

const RELAY_CONNECT_TIMEOUT_MS = 5_000
const RELAY_SUBDIR = 'relay'

let activeRuntimeDir: string | null = null
let cachedClient: DaemonClient | null = null
let cachedHandle: DaemonProcessHandle | null = null
let inFlightEnsure: Promise<DaemonClient | null> | null = null
let inFlightRuntimeDir: string | null = null
let shutdownEpoch = 0
let lastShutdownKillDaemon = false

export function relayRuntimeDirFor(primaryRuntimeDir: string): string {
  return join(primaryRuntimeDir, RELAY_SUBDIR)
}

function attachClientLifecycle(client: DaemonClient, relayRuntimeDir: string): void {
  client.onDisconnected(() => {
    if (cachedClient === client && activeRuntimeDir === relayRuntimeDir) {
      cachedClient = null
    }
  })
}

async function connectRelayClient(relayRuntimeDir: string): Promise<DaemonClient | null> {
  const socketPath = getDaemonSocketPath(relayRuntimeDir)
  const tokenPath = getDaemonTokenPath(relayRuntimeDir)
  const client = new DaemonClient({ socketPath, tokenPath })
  try {
    await client.ensureConnectedWithin(RELAY_CONNECT_TIMEOUT_MS)
    if (!client.getDaemonIdentity()?.providerRelay) {
      client.disconnect()
      return null
    }
    attachClientLifecycle(client, relayRuntimeDir)
    activeRuntimeDir = relayRuntimeDir
    cachedClient = client
    return client
  } catch {
    client.disconnect()
    return null
  }
}

async function killAdoptedRelayDaemon(relayRuntimeDir: string): Promise<void> {
  const socketPath = getDaemonSocketPath(relayRuntimeDir)
  const tokenPath = getDaemonTokenPath(relayRuntimeDir)
  const pidPath = getDaemonPidPath(relayRuntimeDir)
  const client = new DaemonClient({ socketPath, tokenPath })
  try {
    await client.ensureConnectedWithin(1_500)
    await client.request('shutdown', { killSessions: true }, 2_000)
  } catch {
    // Already exited or unreachable; fall through to stale endpoint cleanup.
  } finally {
    client.disconnect()
  }
  await Promise.all([
    rm(socketPath, { force: true }).catch(() => {}),
    rm(tokenPath, { force: true }).catch(() => {}),
    rm(pidPath, { force: true }).catch(() => {})
  ])
}

/**
 * Adopts an already-running dedicated Node relay daemon if present without spawning one.
 * Used at startup so chat turns and bot tool fronts from a prior Orca launch are recovered
 * even when the primary PTY host is Rust `orca-terminal-host`.
 */
export async function adoptExistingLazyRelayClient(
  primaryRuntimeDir: string | null
): Promise<DaemonClient | null> {
  if (!primaryRuntimeDir || (process.platform !== 'darwin' && process.platform !== 'linux')) {
    return null
  }
  const relayRuntimeDir = relayRuntimeDirFor(primaryRuntimeDir)
  if (cachedClient?.isConnected && activeRuntimeDir === relayRuntimeDir) {
    return cachedClient
  }
  const socketPath = getDaemonSocketPath(relayRuntimeDir)
  try {
    await access(socketPath)
  } catch {
    return null
  }
  const epoch = shutdownEpoch
  const client = await connectRelayClient(relayRuntimeDir)
  if (client && epoch !== shutdownEpoch) {
    client.disconnect()
    if (cachedClient === client) {
      cachedClient = null
      activeRuntimeDir = null
    }
    return null
  }
  return client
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
  if (!primaryRuntimeDir || (process.platform !== 'darwin' && process.platform !== 'linux')) {
    return null
  }
  const relayRuntimeDir = relayRuntimeDirFor(primaryRuntimeDir)
  if (cachedClient?.isConnected && activeRuntimeDir === relayRuntimeDir) {
    return cachedClient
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
      const client = await connectRelayClient(relayRuntimeDir)
      if (epoch !== shutdownEpoch) {
        client?.disconnect()
        if (cachedClient === client) {
          cachedClient = null
          activeRuntimeDir = null
        }
        if (cachedHandle === handle) {
          cachedHandle = null
        }
        handle.releaseAdoptionLease?.()
        if (lastShutdownKillDaemon) {
          await handle.shutdown().catch(() => {})
        }
        return null
      }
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

/** Disconnects our client to the lazy relay daemon without killing live relays on ordinary quit. */
export async function shutdownLazyRelayClient(options?: { killDaemon?: boolean }): Promise<void> {
  shutdownEpoch += 1
  lastShutdownKillDaemon = Boolean(options?.killDaemon)
  const client = cachedClient
  const handle = cachedHandle
  const runtimeDir = activeRuntimeDir
  cachedClient = null
  cachedHandle = null
  activeRuntimeDir = null
  inFlightEnsure = null
  inFlightRuntimeDir = null
  client?.disconnect()
  handle?.releaseAdoptionLease?.()
  if (options?.killDaemon) {
    if (handle) {
      await handle.shutdown().catch(() => {})
    } else if (runtimeDir) {
      await killAdoptedRelayDaemon(runtimeDir)
    }
  }
}
