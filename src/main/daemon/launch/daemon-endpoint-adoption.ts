import { readFile } from 'node:fs/promises'
import { hasErrorCode } from '../endpoint/identity/daemon-process-inspection'
import { parseDaemonPidFile } from '../endpoint/identity/daemon-pid-file-parse'
import { authenticateDaemonEndpoint } from '../transport/client/daemon-endpoint-authentication'
import { DaemonClient } from '../transport/client/daemon-client'
import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'
import { daemonRecoveryProbeTimeoutMs } from './daemon-recovery-budget'
import {
  endpointIsProvenDead,
  probeSocketConnect
} from '../endpoint/publication/daemon-endpoint-probe'
import {
  readDaemonPidRecordAsync,
  sameEndpointIdentity
} from '../endpoint/identity/daemon-endpoint-incarnation'
import { readDaemonProcessIncarnation } from '../endpoint/identity/daemon-ready-identity'
import { readSystemBootId } from '../../system/system-boot'
import {
  type DaemonPidFile,
  type DaemonProcessHandle,
  type DaemonSpawner,
  getDaemonSocketPath,
  getDaemonTokenPath,
  replaceDaemonPidFile
} from './daemon-spawner'

export class DaemonEndpointOwnershipError extends Error {
  readonly canceled?: true
  constructor(message: string, options?: { canceled?: true }) {
    super(message)
    if (options?.canceled) {
      this.canceled = true
    }
  }
}

export class DaemonOperationCanceledError extends Error {
  readonly canceled = true
  constructor(message: string) {
    super(message)
    this.name = 'DaemonOperationCanceledError'
  }
}

type DaemonEndpointIdentityReader = {
  getDaemonIdentity?: () => DaemonEndpointIdentity | null
}

function readDaemonEndpointIdentity(
  client: DaemonEndpointIdentityReader
): DaemonEndpointIdentity | null {
  return client.getDaemonIdentity?.() ?? null
}

export async function assertDaemonEndpointOwner(
  runtimeDir: string,
  expected: number | DaemonEndpointIdentity,
  endpointMayBeGone: boolean,
  onLiveOwnerObserved?: (owner: DaemonEndpointIdentity) => void
): Promise<void> {
  const socketPath = getDaemonSocketPath(runtimeDir)
  // Only a proven-dead endpoint skips the check; a timeout or EPERM proves nothing.
  if (endpointMayBeGone && endpointIsProvenDead(await probeSocketConnect(socketPath))) {
    return
  }
  // A stream timeout must not hide a replacement already authenticated on control.
  const assertControlIdentity = (actual: DaemonEndpointIdentity | null): void => {
    if (
      !actual ||
      (typeof expected === 'number'
        ? actual.pid !== expected
        : !sameEndpointIdentity(expected, actual))
    ) {
      if (actual) {
        onLiveOwnerObserved?.(actual)
      }
      throw new DaemonEndpointOwnershipError(
        'Daemon restart aborted: the endpoint is owned by a different daemon than expected'
      )
    }
  }
  const client = new DaemonClient({
    socketPath,
    tokenPath: getDaemonTokenPath(runtimeDir),
    assertControlIdentity
  })
  try {
    await client.ensureConnected()
  } finally {
    client.disconnect()
  }
}

export async function beginDaemonAdoption(
  socketPath: string,
  tokenPath: string,
  pidPath: string,
  recoveryDeadlineMs: number,
  onLiveOwnerObserved?: (owner: DaemonEndpointIdentity) => void
) {
  const initialOwner = await readDaemonPidRecordAsync(pidPath)
  let adoptionIdentity: DaemonEndpointIdentity | null = null
  const observedControlOwners: DaemonEndpointIdentity[] = []
  const assertControlIdentity = (identity: DaemonEndpointIdentity | null): void => {
    if (identity && !observedControlOwners.some((prev) => sameEndpointIdentity(prev, identity))) {
      observedControlOwners.push(identity)
    }
  }
  let adoptionClient: DaemonClient | null = new DaemonClient({
    socketPath,
    tokenPath,
    assertControlIdentity
  })
  try {
    await adoptionClient.ensureConnectedWithin(daemonRecoveryProbeTimeoutMs(recoveryDeadlineMs))
    adoptionIdentity = adoptionClient.getDaemonIdentity()
    await reconcileDaemonPidOwnership(adoptionClient, pidPath)
  } catch {
    adoptionClient.disconnect()
    adoptionClient = null
    adoptionIdentity ??= observedControlOwners[0] ?? null
    for (const owner of observedControlOwners) {
      onLiveOwnerObserved?.(owner)
    }
  }
  const takeAdoptionClient = (): DaemonClient | null => {
    const taken = adoptionClient
    adoptionClient = null
    return taken
  }
  return {
    initialOwner,
    adoptionIdentity,
    takeAdoptionClient,
    releaseAdoptionClient: () => takeAdoptionClient()?.disconnect()
  }
}

export async function holdDaemonAdoptionLease(
  handle: DaemonProcessHandle | ((identity: DaemonEndpointIdentity | null) => DaemonProcessHandle),
  options: {
    socketPath: string
    tokenPath: string
    pidPath: string
    connectedClient?: DaemonClient
    expectedIdentity?: DaemonEndpointIdentity
    onLiveOwnerObserved?: (owner: DaemonEndpointIdentity) => void
  }
): Promise<DaemonProcessHandle> {
  const { socketPath, tokenPath, pidPath, connectedClient, expectedIdentity } = options
  const observedOwners: DaemonEndpointIdentity[] = []
  const recordOwner = (identity: DaemonEndpointIdentity | null): void => {
    if (
      identity &&
      (!expectedIdentity || !sameEndpointIdentity(expectedIdentity, identity)) &&
      !observedOwners.some((prev) => sameEndpointIdentity(prev, identity))
    ) {
      observedOwners.push(identity)
    }
  }
  const client =
    connectedClient ??
    new DaemonClient({ socketPath, tokenPath, assertControlIdentity: recordOwner })
  try {
    await client.ensureConnected()
    const actualIdentity = readDaemonEndpointIdentity(client)
    if (
      expectedIdentity &&
      (!actualIdentity || !sameEndpointIdentity(expectedIdentity, actualIdentity))
    ) {
      recordOwner(actualIdentity)
      throw new DaemonEndpointOwnershipError('Daemon endpoint ownership changed during startup')
    }
    await reconcileDaemonPidOwnership(client, pidPath)
    const leased = typeof handle === 'function' ? handle(actualIdentity) : handle
    if (actualIdentity && !leased.observedIdentity) {
      leased.observedIdentity = actualIdentity
    }
    leased.releaseAdoptionLease = () => client.disconnect()
    return leased
  } catch (error) {
    for (const owner of observedOwners) {
      options.onLiveOwnerObserved?.(owner)
    }
    client.disconnect()
    throw error
  }
}

export async function reconcileDaemonPidOwnership(
  client: Pick<DaemonClient, 'getDaemonIdentity' | 'socketPath' | 'tokenPath' | 'protocolVersion'>,
  pidPath?: string
): Promise<void> {
  const endpointIdentity = readDaemonEndpointIdentity(client)
  if (!pidPath || !endpointIdentity) {
    return
  }
  let observed: string | null
  try {
    observed = await readFile(pidPath, 'utf8')
  } catch (error) {
    if (!hasErrorCode(error, 'ENOENT')) {
      return
    }
    observed = null
  }
  const record = observed === null ? null : parseDaemonPidFile(observed)
  if (
    record &&
    sameEndpointIdentity(record, endpointIdentity) &&
    (!endpointIdentity.launchSocketPath ||
      record.launchSocketPath === endpointIdentity.launchSocketPath) &&
    (!endpointIdentity.launchTokenPath ||
      record.launchTokenPath === endpointIdentity.launchTokenPath)
  ) {
    return
  }
  // Rebuild freshness, host-pinning and PID-reuse metadata from the authenticated owner.
  const { pid, startedAtMs, launchNonce } = endpointIdentity
  const ownerMetadata = await readDaemonOwnerMetadata(endpointIdentity)
  // The original connection can still reach A after B has published the canonical endpoint.
  const canonical = await authenticateDaemonEndpoint(client).catch(() => null)
  const authenticated = readDaemonEndpointIdentity(client)
  if (
    !canonical ||
    !sameEndpointIdentity(endpointIdentity, canonical) ||
    !authenticated ||
    !sameEndpointIdentity(endpointIdentity, authenticated)
  ) {
    return
  }
  if (
    !replaceDaemonPidFile(pidPath, { pid, startedAtMs, launchNonce, ...ownerMetadata }, observed)
  ) {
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
