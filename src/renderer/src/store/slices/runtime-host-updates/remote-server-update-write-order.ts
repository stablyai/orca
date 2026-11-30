import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { RemoteServerUpdateEntry } from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { pairingRevisionOf } from '../runtime-status/runtime-environment-peer-replacement'

/**
 * Orders writes to each server's update entry. Every check or update takes the next number in one
 * shared sequence and publishes only while it holds its server's newest number, so a response
 * that sampled the host earlier cannot replace newer state. A refresh marks the sequence before
 * listing servers and leaves alone any server whose entry an update claimed, and still owns, since.
 */
export function createRemoteServerUpdateWriteOrder() {
  let sequence = 0
  const latest = new Map<string, { claim: number; pairing: number | null }>()
  const operations = new Map<string, number>()
  const claim = (environmentId: string, pairing: number | null): number => {
    sequence += 1
    latest.set(environmentId, { claim: sequence, pairing })
    return sequence
  }
  return {
    /** Claims the next write for this server's pairing; earlier claims can no longer publish. */
    claim,
    /** claim for an update operation, which a refresh begun earlier must not replace. */
    claimOperation(environmentId: string, pairing: number | null): number {
      const operation = claim(environmentId, pairing)
      operations.set(environmentId, operation)
      return operation
    },
    isLatest(environmentId: string, claimed: number): boolean {
      return latest.get(environmentId)?.claim === claimed
    },
    /** The current point in the sequence, for operationSince. */
    mark(): number {
      return sequence
    },
    /** An update claimed this server after the mark and still owns its entry. */
    operationSince(environmentId: string, mark: number): boolean {
      const operation = operations.get(environmentId)
      return (
        operation !== undefined &&
        operation > mark &&
        latest.get(environmentId)?.claim === operation
      )
    },
    /** The pairing revision the newest write was for: undefined before any write, null if unknown. */
    pairingOf(environmentId: string): number | null | undefined {
      return latest.get(environmentId)?.pairing
    }
  }
}

const UPDATE_RUNNING_PHASES: ReadonlySet<RemoteServerUpdateEntry['phase']> = new Set([
  'queued',
  'checking-update',
  'downloading',
  'restarting'
])

/** The verified runtime a host answers as now; null while unreachable, revoked or unverified. */
function verifiedRuntimeId(entry: RuntimeEnvironmentStatus | undefined): string | null {
  return entry?.status?.runtimeId ?? null
}

/**
 * Whether the host now answers, verified, as a runtime this entry did not see. A running update
 * owns its entry, and a fresh "checking" entry already has the check that will settle it.
 */
export function isRemoteServerUpdateStale(
  entry: RemoteServerUpdateEntry,
  status: RuntimeEnvironmentStatus | undefined
): boolean {
  const runtimeId = verifiedRuntimeId(status)
  return (
    runtimeId !== null &&
    runtimeId !== entry.runtimeId &&
    entry.phase !== 'checking' &&
    !UPDATE_RUNNING_PHASES.has(entry.phase)
  )
}

/**
 * Servers whose update entry this status publication makes stale. Only a change in this
 * publication counts, so an unchanged host is never re-checked twice.
 */
export function remoteServersToRecheck(
  entries: ReadonlyMap<string, RemoteServerUpdateEntry>,
  statuses: ReadonlyMap<string, RuntimeEnvironmentStatus>,
  previousStatuses: ReadonlyMap<string, RuntimeEnvironmentStatus>
): string[] {
  const stale: string[] = []
  for (const entry of entries.values()) {
    const status = statuses.get(entry.environmentId)
    if (
      verifiedRuntimeId(status) !== verifiedRuntimeId(previousStatuses.get(entry.environmentId)) &&
      isRemoteServerUpdateStale(entry, status)
    ) {
      stale.push(entry.environmentId)
    }
  }
  return stale
}

/** Entries whose server left the catalog or was re-paired under the same ID. */
export function findRemoteServerPairingChanges(
  entries: ReadonlyMap<string, RemoteServerUpdateEntry>,
  environments: readonly PublicKnownRuntimeEnvironment[],
  recordedPairingOf: (environmentId: string) => number | null | undefined
): { removed: string[]; repaired: PublicKnownRuntimeEnvironment[] } {
  const byId = new Map(environments.map((environment) => [environment.id, environment]))
  const removed: string[] = []
  const repaired: PublicKnownRuntimeEnvironment[] = []
  for (const environmentId of entries.keys()) {
    const environment = byId.get(environmentId)
    const recorded = recordedPairingOf(environmentId)
    if (!environment) {
      removed.push(environmentId)
    } else if (recorded != null && recorded !== pairingRevisionOf(environment)) {
      repaired.push(environment)
    }
  }
  return { removed, repaired }
}
