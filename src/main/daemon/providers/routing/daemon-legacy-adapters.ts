import { readdir, unlink } from 'node:fs/promises'
import { shortDaemonSocketDir } from '../../endpoint/publication/daemon-socket-endpoint-path'
import {
  getDaemonHistoryDir as getHistoryDir,
  probeDaemonSocket as probeSocket
} from '../../launch/daemon-launch-paths'
import { legacyDaemonMayStillRun } from '../../launch/daemon-legacy-process-liveness'
import { readDaemonPidRecordAsync } from '../../endpoint/identity/daemon-endpoint-incarnation'
import { DaemonClient } from '../../transport/client/daemon-client'
import { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import type { DaemonPtyAdapterOptions } from '../adapter/daemon-pty-adapter-options'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath
} from '../../launch/daemon-spawner'
import {
  PREVIOUS_DAEMON_PROTOCOL_VERSIONS,
  RUST_PTY_HANDOVER_PROTOCOL_VERSION
} from '../../protocol/daemon-protocol-version'
import type { CrossProtocolHandoverOptions } from '../../launch/daemon-live-handover-gate'
import { vacateV77Address } from '../../launch/daemon-move-aside'
import { tryCrossProtocolDaemonHandover } from '../../launch/daemon-live-handover'
import { isFileMissing } from '#shared/errors/errno-code'

type DiscoveredLegacyDaemonEndpoint = {
  protocolVersion: number
  socketPath: string
  tokenPath: string
  pidPath: string
}

async function readPresentArtifactNames(
  runtimeDir: string
): Promise<Set<string> | null | 'missing'> {
  if (process.platform === 'win32') {
    return null
  }
  let runtimeEntries: string[]
  try {
    runtimeEntries = await readdir(runtimeDir)
  } catch (error) {
    return isFileMissing(error) ? 'missing' : null
  }
  const names = new Set(runtimeEntries)
  const uid = process.getuid?.()
  if (uid !== undefined) {
    try {
      for (const entry of await readdir(shortDaemonSocketDir(runtimeDir, uid))) {
        names.add(entry)
      }
    } catch (error) {
      if (!isFileMissing(error)) {
        return null
      }
    }
  }
  return names
}

function hasGenerationArtifact(names: ReadonlySet<string>, protocolVersion: number): boolean {
  const prefix = `daemon-v${protocolVersion}.`
  return names.has(`${prefix}sock`) || names.has(`${prefix}pid`) || names.has(`${prefix}token`)
}

/** Discovers reachable daemon versions (current + legacy) and whether any unreachable generation may still run. */
export async function discoverRelayDaemonVersions(
  runtimeDir: string,
  skipVersions: ReadonlySet<number>,
  currentVersion: number,
  probeCurrent: (socketPath: string) => Promise<boolean>
): Promise<{ versions: number[]; unreachable: boolean; currentUnreachable: boolean }> {
  const versions: number[] = []
  let unreachable = false
  if (!skipVersions.has(currentVersion)) {
    if (await probeCurrent(getDaemonSocketPath(runtimeDir, currentVersion))) {
      versions.push(currentVersion)
    } else if (await legacyDaemonMayStillRun(runtimeDir, currentVersion)) {
      unreachable = true
    }
  }
  const currentUnreachable = unreachable
  const legacy = await discoverLegacyDaemonEndpoints(runtimeDir, {
    skipVersions,
    onUnreachable: () => {
      unreachable = true
    }
  })
  return {
    versions: [...versions, ...legacy.map((e) => e.protocolVersion)],
    unreachable,
    currentUnreachable
  }
}

/**
 * Discovers live older-protocol daemon endpoints in `runtimeDir` without spawning.
 * Removes stale pid/token files only when the endpoint is unreachable and the process is proven gone.
 */
export async function discoverLegacyDaemonEndpoints(
  runtimeDir: string,
  options?: {
    skipVersions?: ReadonlySet<number>
    onUnreachable?: (protocolVersion: number) => void
    protocolVersions?: readonly number[]
  }
): Promise<DiscoveredLegacyDaemonEndpoint[]> {
  const presentNames = await readPresentArtifactNames(runtimeDir)
  if (presentNames === 'missing') {
    return []
  }
  const endpoints: DiscoveredLegacyDaemonEndpoint[] = []
  for (const protocolVersion of options?.protocolVersions ?? PREVIOUS_DAEMON_PROTOCOL_VERSIONS) {
    if (options?.skipVersions?.has(protocolVersion)) {
      continue
    }
    if (presentNames !== null && !hasGenerationArtifact(presentNames, protocolVersion)) {
      continue
    }
    const socketPath = getDaemonSocketPath(runtimeDir, protocolVersion)
    const tokenPath = getDaemonTokenPath(runtimeDir, protocolVersion)
    const pidPath = getDaemonPidPath(runtimeDir, protocolVersion)
    if (!(await probeSocket(socketPath))) {
      // Keep records when the PID probe succeeds: a transient socket failure must not orphan live sessions.
      // Keep unreadable ones too: they are exit proof's only sign that this generation may still run.
      if (await legacyDaemonMayStillRun(runtimeDir, protocolVersion)) {
        options?.onUnreachable?.(protocolVersion)
      } else {
        for (const stalePath of [pidPath, tokenPath]) {
          try {
            await unlink(stalePath)
          } catch {
            // Stale-record cleanup must not block discovery.
          }
        }
      }
      continue
    }
    endpoints.push({ protocolVersion, socketPath, tokenPath, pidPath })
  }
  return endpoints
}

// Isolated runtimes must keep discovery history outside app userData.
export async function createLegacyDaemonAdapters(
  runtimeDir: string,
  historyPath = getHistoryDir(),
  currentEndpoint?: CrossProtocolHandoverOptions['current'],
  retained = new Set<DaemonClient>(),
  legacyProtocolVersions?: readonly number[]
): Promise<DaemonPtyAdapter[]> {
  const endpoints = await discoverLegacyDaemonEndpoints(
    runtimeDir,
    legacyProtocolVersions ? { protocolVersions: legacyProtocolVersions } : undefined
  )
  const remaining: DaemonPtyAdapter[] = []
  for (const found of endpoints) {
    const endpoint = currentEndpoint ? await vacateV77Address(runtimeDir, found) : found
    let imported: string | undefined
    if (currentEndpoint && endpoint.protocolVersion >= RUST_PTY_HANDOVER_PROTOCOL_VERSION) {
      let status = await tryCrossProtocolDaemonHandover({
        onImported: (nonce) => void (imported = nonce),
        legacy: endpoint,
        current: currentEndpoint
      })
      if (status === 'unknown') {
        const probe = new DaemonClient(endpoint)
        await probe.ensureConnectedWithin(3000).catch(() => {})
        const identity = probe.getDaemonIdentity()
        probe.disconnect()
        if (identity?.retainedForChats) {
          status = 'retained'
        } else if (identity && identity.launchNonce !== imported) {
          imported = undefined
        } else if (await endpointGone(runtimeDir, probe)) {
          continue
        }
      }
      if (status === 'retained') {
        retained.add(new DaemonClient(endpoint))
        continue
      }
      if (status === 'retired') {
        continue
      }
    }
    const options = {
      ...endpoint,
      pidRecord: await readDaemonPidRecordAsync(endpoint.pidPath),
      profileScope: runtimeDir,
      runtimeDir,
      historyPath
    }
    const source = imported
    remaining.push(
      new DaemonPtyAdapter(
        source ? { ...options, hasHandedOver: hasImportedSourceLeft(runtimeDir, source) } : options
      )
    )
  }
  return remaining
}

// A confirmed source can finish its last chat between the socket probe and our first hello.
function hasImportedSourceLeft(
  runtimeDir: string,
  source: string
): NonNullable<DaemonPtyAdapterOptions['hasHandedOver']> {
  return async (client, lastIdentity) =>
    (await endpointGone(runtimeDir, client)) && (lastIdentity()?.launchNonce ?? source) === source
}

async function endpointGone(dir: string, client: DaemonClient): Promise<boolean> {
  return (
    !(await probeSocket(client.socketPath)) &&
    !(await legacyDaemonMayStillRun(dir, client.protocolVersion)) &&
    !client.isConnected()
  )
}

const trackedRetainedRelays = new WeakSet<DaemonClient>()

async function connectRetainedRelay(
  runtimeDir: string,
  clients: Set<DaemonClient>,
  client: DaemonClient
): Promise<void> {
  const dropIfGone = async () => {
    if (await endpointGone(runtimeDir, client)) {
      clients.delete(client)
    }
  }
  if (!trackedRetainedRelays.has(client)) {
    trackedRetainedRelays.add(client)
    client.onDisconnected(() => void dropIfGone())
    client.connectedListeners.add(() => {
      if (!client.getDaemonIdentity()?.retainedForChats) {
        clients.delete(client)
        client.disconnect()
      }
    })
  }
  if (!client.isConnected()) {
    await client.ensureConnectedWithin(3000).catch(dropIfGone)
  }
}

/** Reclassify an authenticated chat-only legacy adapter without interrupting its live relay client. */
export function adoptRetainedRelay(
  runtimeDir: string,
  clients: Set<DaemonClient>,
  adapter: DaemonPtyAdapter
): void {
  const client = adapter.detachForRetainedRelays()
  clients.add(client)
  void connectRetainedRelay(runtimeDir, clients, client)
}

/** A retained daemon can finish its last chat before the first relay hello. */
export async function connectRetainedRelays(
  runtimeDir: string,
  clients: Set<DaemonClient>
): Promise<void> {
  await Promise.all([...clients].map((client) => connectRetainedRelay(runtimeDir, clients, client)))
}
