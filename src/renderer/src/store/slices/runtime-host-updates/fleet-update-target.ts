import { isListedRemoteServer } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { UpdateStatus } from '../../../../../shared/updater/update-status-types'
import {
  checkingRemoteServerUpdateEntry,
  type RemoteServerUpdateEntry
} from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import type { RuntimeStatuses } from '../runtime-status/views/runtime-host-status-entry'

/** The release servers are inspected against, and the verified hosts that inspection covered. */
export type FleetInspection = { target: string; hostSetKey: string }

/**
 * The desktop's offered release, held through the `checking` and `error` states a background check
 * passes through, so the fleet target never flaps back to the running version and forward again.
 */
export function reduceFleetTargetLatch(latch: string | null, status: UpdateStatus): string | null {
  // Local and dedicated-channel builds can't pass the remote exact-target gate.
  if (status.source !== undefined) {
    return latch
  }
  switch (status.state) {
    case 'available':
      return status.externallyManaged ? latch : status.version
    case 'downloading':
    case 'downloaded':
      return status.version
    case 'not-available':
    case 'idle':
      return null
    case 'checking':
    case 'error':
      return latch
  }
}

/** The one target every server inspection compares against: the latched offer, else this app. */
export function deriveFleetTarget(
  status: UpdateStatus,
  latch: string | null,
  runningVersion: string | null
): string | null {
  return reduceFleetTargetLatch(latch, status) ?? runningVersion
}

/** Sorted ids of listed servers whose status this pairing verified, one per line. */
export function verifiedFleetHostSetKey(
  environments: readonly PublicKnownRuntimeEnvironment[],
  statuses: RuntimeStatuses
): string {
  return environments
    .filter(
      (environment) =>
        isListedRemoteServer(environment) &&
        statuses.get(environment.id)?.snapshot?.verification === 'verified'
    )
    .map((environment) => environment.id)
    .sort()
    .join('\n')
}

export const sameFleetInspection = (left: FleetInspection | null, right: FleetInspection) =>
  left?.target === right.target && left.hostSetKey === right.hostSetKey

/** Hosts that joined a set already inspected for the same target; null when every host needs a look. */
export function joinedFleetHostIds(
  last: FleetInspection | null,
  next: FleetInspection
): string[] | null {
  if (!last || last.target !== next.target || last.hostSetKey === '') {
    return null
  }
  const inspected = new Set(last.hostSetKey.split('\n'))
  // A host that left needs no read: the rows still listed already describe this target.
  return next.hostSetKey.split('\n').filter((id) => !inspected.has(id))
}

/** Rows while a refresh reads `only` (or every listed server); rows it skips stay as they are. */
export function refreshingRemoteServerRows(
  environments: readonly PublicKnownRuntimeEnvironment[],
  previous: ReadonlyMap<string, RemoteServerUpdateEntry>,
  only: ReadonlySet<string> | undefined,
  keep: (row: RemoteServerUpdateEntry) => boolean = () => false
): Map<string, RemoteServerUpdateEntry> {
  const rows = new Map<string, RemoteServerUpdateEntry>()
  for (const environment of environments) {
    const existing = previous.get(environment.id)
    if ((only && !only.has(environment.id)) || (existing && keep(existing))) {
      // Kept by reference, so a re-pair read or a fleet run holding this row still owns it.
      if (existing) {
        rows.set(environment.id, existing)
      }
    } else {
      rows.set(
        environment.id,
        existing
          ? { ...existing, name: environment.name }
          : checkingRemoteServerUpdateEntry(environment)
      )
    }
  }
  return rows
}
