import { isListedRemoteServer } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { UpdateStatus } from '../../../../../shared/updater/update-status-types'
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
    default:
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
