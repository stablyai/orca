import { join } from 'node:path'
import { createOutOfProcessLauncher } from '../launch/daemon-out-of-process-launcher'
import { probeDaemonSocket } from '../launch/daemon-launch-paths'
import { cleanupDaemonForProtocol } from '../launch/daemon-protocol-cleanup'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath,
  type DaemonProcessHandle
} from '../launch/daemon-spawner'
import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import { DaemonClient } from '../transport/client/daemon-client'

const RELAY_CONNECT_TIMEOUT_MS = 5_000
const RELAY_SUBDIR = 'relay'

let activeRuntimeDir: string | null = null
let cachedClient: DaemonClient | null = null
let cachedHandle: DaemonProcessHandle | null = null
let inFlightEnsure: Promise<DaemonClient | null> | null = null
let inFlightRuntimeDir: string | null = null

function relayRuntimeDirFor(primaryRuntimeDir: string): string {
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
  if (!(await probeDaemonSocket(socketPath))) {
    return null
  }
  return connectRelayClient(relayRuntimeDir)
}

/**
 * Lazily launches (or adopts) a dedicated Node relay daemon in `<runtimeDir>/relay` when the
 * primary PTY host is Rust `orca-terminal-host` and does not host provider relays / tool fronts.
 * Terminal-only users never spawn this process; chat/bot users get full restart continuity.
 */
export async function ensureLazyRelayClient(
  primaryRuntimeDir: string | null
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
  const ensurePromise: Promise<DaemonClient | null> = (async (): Promise<DaemonClient | null> => {
    try {
      const socketPath = getDaemonSocketPath(relayRuntimeDir)
      const tokenPath = getDaemonTokenPath(relayRuntimeDir)
      const pidPath = getDaemonPidPath(relayRuntimeDir)
      const launcher = createOutOfProcessLauncher(relayRuntimeDir, {
        macosLoginSessionWatch: process.platform === 'darwin',
        disableRustDaemon: true
      })
      const handle = await launcher(socketPath, tokenPath, pidPath)
      cachedHandle = handle
      return await connectRelayClient(relayRuntimeDir)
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
      await cleanupDaemonForProtocol(runtimeDir, PROTOCOL_VERSION).catch(() => {})
    }
  }
}
