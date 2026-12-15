import { readFileSync } from 'node:fs'
import { DaemonClient } from '../transport/client/daemon-client'
import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'
import { readDaemonProcessIncarnation } from '../endpoint/identity/daemon-ready-identity'
import { parseDaemonPidFile } from '../endpoint/identity/daemon-pid-file-parse'
import { readSystemBootId } from '../../system/system-boot'
import {
  type DaemonPidFile,
  type DaemonProcessHandle,
  type DaemonSpawner,
  replaceDaemonPidFile
} from './daemon-spawner'

export class DaemonEndpointOwnershipError extends Error {}

type DaemonEndpointIdentityReader = {
  getDaemonIdentity?: () => DaemonEndpointIdentity | null
}

function readDaemonEndpointIdentity(
  client: DaemonEndpointIdentityReader
): DaemonEndpointIdentity | null {
  return client.getDaemonIdentity?.() ?? null
}

export async function holdDaemonAdoptionLease(
  handle: DaemonProcessHandle,
  options: {
    socketPath: string
    tokenPath: string
    pidPath: string
    connectedClient?: DaemonClient
    expectedIdentity?: DaemonEndpointIdentity
  }
): Promise<DaemonProcessHandle> {
  const { socketPath, tokenPath, pidPath, connectedClient, expectedIdentity } = options
  const client = connectedClient ?? new DaemonClient({ socketPath, tokenPath })
  let authenticatedIdentity: DaemonEndpointIdentity | null = null
  try {
    await client.ensureConnected()
    authenticatedIdentity = readDaemonEndpointIdentity(client)
    if (expectedIdentity) {
      if (
        !authenticatedIdentity ||
        authenticatedIdentity.pid !== expectedIdentity.pid ||
        authenticatedIdentity.startedAtMs !== expectedIdentity.startedAtMs ||
        authenticatedIdentity.launchNonce !== expectedIdentity.launchNonce
      ) {
        throw new DaemonEndpointOwnershipError('Daemon endpoint ownership changed during startup')
      }
    }
    await reconcileDaemonPidOwnership(client, pidPath)
  } catch (error) {
    client.disconnect()
    throw error
  }
  if (authenticatedIdentity) {
    handle.authenticatedIdentity = { ...authenticatedIdentity }
  }
  handle.releaseAdoptionLease = () => client.disconnect()
  return handle
}

export async function reconcileDaemonPidOwnership(
  client: DaemonEndpointIdentityReader,
  pidPath?: string
): Promise<void> {
  const endpointIdentity = readDaemonEndpointIdentity(client)
  if (!pidPath || !endpointIdentity || pidRecordMatchesEndpoint(pidPath, endpointIdentity)) {
    return
  }
  // Rebuild freshness, host-pinning and PID-reuse metadata from the authenticated owner.
  const { pid, startedAtMs, launchNonce } = endpointIdentity
  const ownerMetadata = await readDaemonOwnerMetadata(endpointIdentity)
  if (!replaceDaemonPidFile(pidPath, { pid, startedAtMs, launchNonce, ...ownerMetadata })) {
    // Failed PID-record repair must not prevent adopting a healthy daemon.
    console.warn(
      '[daemon] Could not repair daemon PID ownership; adopting the authenticated endpoint anyway'
    )
    return
  }
  console.warn('[daemon] Repaired daemon PID ownership to match the authenticated endpoint')
}

/** Use hello metadata: space-joined command lines cannot reliably recover paths containing spaces. */
async function readDaemonOwnerMetadata(
  identity: DaemonEndpointIdentity
): Promise<Partial<DaemonPidFile>> {
  const metadata: Partial<DaemonPidFile> = {}
  if (identity.entryPath) {
    metadata.entryPath = identity.entryPath
  }
  if (identity.appVersion) {
    metadata.appVersion = identity.appVersion
  }
  if (identity.spawnerExecPath) {
    metadata.spawnerExecPath = identity.spawnerExecPath
  }
  if (identity.launchSocketPath) {
    metadata.launchSocketPath = identity.launchSocketPath
  }
  if (identity.launchTokenPath) {
    metadata.launchTokenPath = identity.launchTokenPath
  }
  const incarnation = await readDaemonProcessIncarnation(identity.pid)
  if (incarnation) {
    metadata.linuxStartTicks = incarnation.linuxStartTicks
    metadata.bootId = incarnation.bootId
  } else {
    // The endpoint just answered, so its daemon runs in this boot.
    const bootId = await readSystemBootId()
    if (bootId) {
      metadata.bootId = bootId
    }
  }
  return metadata
}

function pidRecordMatchesEndpoint(pidPath: string, identity: DaemonEndpointIdentity): boolean {
  try {
    const record = parseDaemonPidFile(readFileSync(pidPath, 'utf8'))
    if (!record) {
      return false
    }
    return (
      record.pid === identity.pid &&
      record.startedAtMs === identity.startedAtMs &&
      record.launchNonce === identity.launchNonce &&
      (!identity.launchSocketPath || record.launchSocketPath === identity.launchSocketPath) &&
      (!identity.launchTokenPath || record.launchTokenPath === identity.launchTokenPath)
    )
  } catch {
    return false
  }
}

export function releaseDaemonAdoptionLease(handle: DaemonProcessHandle | null): void {
  takeDaemonAdoptionLeaseRelease(handle)?.()
}

export function takeDaemonAdoptionLeaseRelease(
  handle: DaemonProcessHandle | null
): (() => void) | undefined {
  const release = handle?.releaseAdoptionLease
  if (!release || !handle) {
    return undefined
  }
  delete handle.releaseAdoptionLease
  return release
}

// Structural, so loading the endpoint error does not pull in the whole adapter graph.
type AdoptedDaemonAdapter = { disconnectOnly(): Promise<void>; dispose(): void }

export async function cleanupFailedDaemonAdoption(
  failedSpawner: DaemonSpawner,
  current: AdoptedDaemonAdapter,
  legacy: AdoptedDaemonAdapter[] = []
): Promise<void> {
  const handle = failedSpawner.getHandle()
  const results = await Promise.allSettled([
    Promise.resolve().then(() => releaseDaemonAdoptionLease(handle)),
    ...legacy.map((entry) => entry.disconnectOnly()),
    (async () => {
      try {
        // Other clients may connect; only daemon-side shutdownIfIdle can prove cleanup safe.
        await current.disconnectOnly()
      } catch (error) {
        current.dispose()
        throw error
      }
    })()
  ])
  const failures = results.flatMap((result) =>
    result.status === 'rejected' ? [result.reason] : []
  )
  if (failures.length > 0) {
    throw new AggregateError(failures, 'Daemon adoption cleanup failed')
  }
}
