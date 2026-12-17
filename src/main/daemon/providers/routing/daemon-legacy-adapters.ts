import { readdir, unlink } from 'node:fs/promises'
import { hasErrorCode } from '../../endpoint/identity/daemon-process-inspection'
import { shortDaemonSocketDir } from '../../endpoint/publication/daemon-socket-endpoint-path'
import {
  getDaemonHistoryDir as getHistoryDir,
  probeDaemonSocket as probeSocket
} from '../../launch/daemon-launch-paths'
import { legacyDaemonMayStillRun } from '../../launch/daemon-legacy-process-liveness'
import { DaemonClient } from '../../transport/client/daemon-client'
import { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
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
import { tryCrossProtocolDaemonHandover } from '../../launch/daemon-live-handover'

export type DiscoveredLegacyDaemonEndpoint = {
  protocolVersion: number
  socketPath: string
  tokenPath: string
  pidPath: string
}

async function readPresentArtifactNames(
  runtimeDir: string
): Promise<Set<string> | null | 'missing'> {
  let runtimeEntries: string[]
  try {
    runtimeEntries = await readdir(runtimeDir)
  } catch (error) {
    if (!hasErrorCode(error, 'ENOENT')) {
      return null
    }
    if (process.platform !== 'win32') {
      return 'missing'
    }
    runtimeEntries = []
  }
  const names = new Set(runtimeEntries)
  const uid = process.getuid?.()
  if (uid !== undefined) {
    try {
      for (const entry of await readdir(shortDaemonSocketDir(runtimeDir, uid))) {
        names.add(entry)
      }
    } catch (error) {
      if (!hasErrorCode(error, 'ENOENT')) {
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
  }
): Promise<DiscoveredLegacyDaemonEndpoint[]> {
  const initialNames = await readPresentArtifactNames(runtimeDir)
  if (initialNames === 'missing') {
    return []
  }
  let presentNames = initialNames
  const livePipes = new Set<number>()
  // Keep cleanup adjacent to each probe when records exist. Never unlink a late publisher's files.
  const cleanWindowsStart =
    process.platform === 'win32' &&
    initialNames !== null &&
    !PREVIOUS_DAEMON_PROTOCOL_VERSIONS.some((version) =>
      hasGenerationArtifact(initialNames, version)
    )
  if (cleanWindowsStart) {
    for (const version of PREVIOUS_DAEMON_PROTOCOL_VERSIONS) {
      if (
        !options?.skipVersions?.has(version) &&
        (await probeSocket(getDaemonSocketPath(runtimeDir, version)))
      ) {
        livePipes.add(version)
      }
    }
    const refreshed = await readPresentArtifactNames(runtimeDir)
    presentNames = refreshed === 'missing' ? null : refreshed
  } else if (process.platform === 'win32') {
    presentNames = null
  }
  const endpoints: DiscoveredLegacyDaemonEndpoint[] = []
  for (const protocolVersion of PREVIOUS_DAEMON_PROTOCOL_VERSIONS) {
    if (options?.skipVersions?.has(protocolVersion)) {
      continue
    }
    const livePipe = livePipes.has(protocolVersion)
    if (
      !livePipe &&
      presentNames !== null &&
      !hasGenerationArtifact(presentNames, protocolVersion)
    ) {
      continue
    }
    const socketPath = getDaemonSocketPath(runtimeDir, protocolVersion)
    const tokenPath = getDaemonTokenPath(runtimeDir, protocolVersion)
    const pidPath = getDaemonPidPath(runtimeDir, protocolVersion)
    if (!livePipe && !(await probeSocket(socketPath))) {
      // Keep records when the PID probe succeeds: a transient socket failure must not orphan live sessions.
      // Keep unreadable ones too: they are exit proof's only sign that this generation may still run.
      if (await legacyDaemonMayStillRun(runtimeDir, protocolVersion)) {
        options?.onUnreachable?.(protocolVersion)
      } else if (!cleanWindowsStart) {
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
  retained = new Set<DaemonClient>()
): Promise<DaemonPtyAdapter[]> {
  const endpoints = await discoverLegacyDaemonEndpoints(runtimeDir)
  const remaining: DaemonPtyAdapter[] = []
  for (const endpoint of endpoints) {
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
    const options = { ...endpoint, profileScope: runtimeDir, runtimeDir, historyPath }
    remaining.push(
      imported ? new ImportedLegacyAdapter(options, imported) : new DaemonPtyAdapter(options)
    )
  }
  return remaining
}

// A confirmed source can finish its last chat between the socket probe and our first hello.
class ImportedLegacyAdapter extends DaemonPtyAdapter {
  constructor(
    opts: ConstructorParameters<typeof DaemonPtyAdapter>[0],
    private readonly source: string
  ) {
    super(opts)
  }

  override async listProcesses(opts?: Parameters<DaemonPtyAdapter['listProcesses']>[0]) {
    try {
      return await super.listProcesses(opts)
    } catch (error) {
      if (
        this.runtimeDir &&
        (await endpointGone(this.runtimeDir, this.client)) &&
        (this.lastAuthenticatedIdentity?.launchNonce ?? this.source) === this.source
      ) {
        this.client.legacyReleaseListeners.forEach((notify) => notify(false))
        return []
      }
      throw error
    }
  }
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
