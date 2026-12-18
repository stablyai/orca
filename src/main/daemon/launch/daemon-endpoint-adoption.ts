import { readFile } from 'node:fs/promises'
import * as procInspect from '../endpoint/identity/daemon-process-inspection'
import { parseDaemonPidFile } from '../endpoint/identity/daemon-pid-file-parse'
import { authenticateDaemonEndpoint } from '../transport/client/daemon-endpoint-authentication'
import { DaemonClient } from '../transport/client/daemon-client'
import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'
import { daemonRecoveryProbeTimeoutMs } from './daemon-recovery-budget'
import * as endpointProbe from '../endpoint/publication/daemon-endpoint-probe'
import * as incarnation from '../endpoint/identity/daemon-endpoint-incarnation'
import { readDaemonProcessIncarnation } from '../endpoint/identity/daemon-ready-identity'
import { readSystemBootId } from '../../system/system-boot'
import * as spawner from './daemon-spawner'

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

const readDaemonEndpointIdentity = (client: {
  getDaemonIdentity?: () => DaemonEndpointIdentity | null
}): DaemonEndpointIdentity | null => client.getDaemonIdentity?.() ?? null

export async function assertDaemonEndpointOwner(
  runtimeDir: string,
  expected: number | DaemonEndpointIdentity,
  endpointMayBeGone: boolean,
  onLiveOwnerObserved?: (owner: DaemonEndpointIdentity) => void
): Promise<void> {
  const socketPath = spawner.getDaemonSocketPath(runtimeDir)
  // Only a proven-dead endpoint skips the check; a timeout or EPERM proves nothing.
  if (
    endpointMayBeGone &&
    endpointProbe.endpointIsProvenDead(await endpointProbe.probeSocketConnect(socketPath))
  ) {
    return
  }
  // A stream timeout must not hide a replacement already authenticated on control.
  const assertControlIdentity = (actual: DaemonEndpointIdentity | null): void => {
    if (
      !actual ||
      (typeof expected === 'number'
        ? actual.pid !== expected
        : !incarnation.sameEndpointIdentity(expected, actual))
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
    tokenPath: spawner.getDaemonTokenPath(runtimeDir),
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
  onLiveOwnerObserved?: (owner: incarnation.DaemonPidOwner) => void
) {
  const initialOwner = await incarnation.readDaemonPidRecordAsync(pidPath)
  let adoptionIdentity: DaemonEndpointIdentity | null = null
  let adoptionFinished = false
  const observedControlOwners: DaemonEndpointIdentity[] = []
  const assertControlIdentity = (identity: DaemonEndpointIdentity | null): void => {
    if (!identity) {
      return
    }
    if (adoptionFinished) {
      if (!adoptionIdentity || !incarnation.sameEndpointIdentity(adoptionIdentity, identity)) {
        onLiveOwnerObserved?.(identity)
      }
    } else if (!observedControlOwners.some((p) => incarnation.sameEndpointIdentity(p, identity))) {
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
    await reconcileDaemonPidOwnership(adoptionClient, pidPath, onLiveOwnerObserved)
  } catch {
    adoptionClient.disconnect()
    adoptionClient = null
    adoptionIdentity ??= observedControlOwners[0] ?? null
    for (const owner of observedControlOwners) {
      onLiveOwnerObserved?.(owner)
    }
  } finally {
    adoptionFinished = true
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
  handle:
    | spawner.DaemonProcessHandle
    | ((identity: DaemonEndpointIdentity | null) => spawner.DaemonProcessHandle),
  options: {
    socketPath: string
    tokenPath: string
    pidPath: string
    connectedClient?: DaemonClient
    expectedIdentity?: DaemonEndpointIdentity
    onLiveOwnerObserved?: (owner: incarnation.DaemonPidOwner) => void
  }
): Promise<spawner.DaemonProcessHandle> {
  const { socketPath, tokenPath, pidPath, connectedClient, expectedIdentity } = options
  const observedOwners: DaemonEndpointIdentity[] = []
  const recordOwner = (identity: DaemonEndpointIdentity | null): void => {
    if (
      identity &&
      (!expectedIdentity || !incarnation.sameEndpointIdentity(expectedIdentity, identity)) &&
      !observedOwners.some((prev) => incarnation.sameEndpointIdentity(prev, identity))
    ) {
      observedOwners.push(identity)
    }
  }
  const reusableClient = connectedClient?.isConnected() ? connectedClient : undefined
  if (connectedClient && !reusableClient) {
    connectedClient.disconnect()
  }
  const client =
    reusableClient ??
    new DaemonClient({ socketPath, tokenPath, assertControlIdentity: recordOwner })
  try {
    await client.ensureConnected()
    const actualIdentity = readDaemonEndpointIdentity(client)
    if (
      expectedIdentity &&
      (!actualIdentity || !incarnation.sameEndpointIdentity(expectedIdentity, actualIdentity))
    ) {
      recordOwner(actualIdentity)
      throw new DaemonEndpointOwnershipError('Daemon endpoint ownership changed during startup')
    }
    await reconcileDaemonPidOwnership(client, pidPath, options.onLiveOwnerObserved)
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
  pidPath?: string,
  onLiveOwnerObserved?: (owner: incarnation.DaemonPidOwner) => void
): Promise<void> {
  const endpointIdentity = readDaemonEndpointIdentity(client)
  if (!pidPath || !endpointIdentity) {
    return
  }
  let observed: string | null
  try {
    observed = await readFile(pidPath, 'utf8')
  } catch (error) {
    if (!procInspect.hasErrorCode(error, 'ENOENT')) {
      return
    }
    observed = null
  }
  const record = observed === null ? null : parseDaemonPidFile(observed)
  if (
    record &&
    !incarnation.sameEndpointIdentity(record, endpointIdentity) &&
    procInspect.inspectProcessLiveness(record.pid).status !== 'exited'
  ) {
    onLiveOwnerObserved?.(record)
  }
  if (
    record &&
    incarnation.sameEndpointIdentity(record, endpointIdentity) &&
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
  for (const other of [canonical, authenticated]) {
    if (other && !incarnation.sameEndpointIdentity(endpointIdentity, other)) {
      onLiveOwnerObserved?.(other)
    }
  }
  if (
    !canonical ||
    !incarnation.sameEndpointIdentity(endpointIdentity, canonical) ||
    !authenticated ||
    !incarnation.sameEndpointIdentity(endpointIdentity, authenticated)
  ) {
    return
  }
  if (
    !spawner.replaceDaemonPidFile(
      pidPath,
      { pid, startedAtMs, launchNonce, ...ownerMetadata },
      observed
    )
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
): Promise<Partial<spawner.DaemonPidFile>> {
  const proc = await readDaemonProcessIncarnation(identity.pid)
  const bootId = proc ? proc.bootId : await readSystemBootId()
  return {
    ...(identity.entryPath ? { entryPath: identity.entryPath } : {}),
    ...(identity.appVersion ? { appVersion: identity.appVersion } : {}),
    ...(identity.spawnerExecPath ? { spawnerExecPath: identity.spawnerExecPath } : {}),
    ...(identity.launchSocketPath ? { launchSocketPath: identity.launchSocketPath } : {}),
    ...(identity.launchTokenPath ? { launchTokenPath: identity.launchTokenPath } : {}),
    ...(proc ? { linuxStartTicks: proc.linuxStartTicks } : {}),
    ...(bootId ? { bootId } : {})
  }
}

export function releaseDaemonAdoptionLease(handle: spawner.DaemonProcessHandle | null): void {
  takeDaemonAdoptionLeaseRelease(handle)?.()
}

export function takeDaemonAdoptionLeaseRelease(
  handle: spawner.DaemonProcessHandle | null
): (() => void) | undefined {
  const release = handle?.releaseAdoptionLease
  if (release && handle) {
    delete handle.releaseAdoptionLease
  }
  return release
}

// Structural, so loading the endpoint error does not pull in the whole adapter graph.
type AdoptedDaemonAdapter = { disconnectOnly(): Promise<void>; dispose(): void }

export async function cleanupFailedDaemonAdoption(
  failedSpawner: spawner.DaemonSpawner,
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
