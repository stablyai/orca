import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { getPairedDeviceIdsByEnvironment } from '../../../../../shared/workspace-view/workspace-creator-visibility'
import type { HostStatusReplacement } from './host-status-transaction-draft'

/** Resolved on first read, so a catalog write reads no host list until something counts pairings. */
export type PairedDeviceIds = {
  readonly resolve: () => ReadonlyMap<string, string>
  readonly isResolved: () => boolean
}

export type PairedDeviceIdState = {
  runtimeEnvironments: readonly PublicKnownRuntimeEnvironment[]
  runtimeStatusByEnvironmentId: Map<string, RuntimeEnvironmentStatus>
  pairedDeviceIdByEnvironmentId: PairedDeviceIds
}

function resolvedPairings(map: ReadonlyMap<string, string>): PairedDeviceIds {
  return { resolve: () => map, isResolved: () => true }
}

export const NO_PAIRED_DEVICE_IDS: PairedDeviceIds = resolvedPairings(new Map())

function lazyPairings(
  environments: readonly PublicKnownRuntimeEnvironment[],
  statuses: ReadonlyMap<string, RuntimeEnvironmentStatus>
): PairedDeviceIds {
  let map: ReadonlyMap<string, string> | null = null
  return {
    resolve: () => (map ??= getPairedDeviceIdsByEnvironment(environments, statuses)),
    isResolved: () => map !== null
  }
}

const environmentIndexes = new WeakMap<
  readonly PublicKnownRuntimeEnvironment[],
  ReadonlyMap<string, PublicKnownRuntimeEnvironment>
>()

/** Built once per catalog array, so a status write for an unknown or unreachable host looks up one row. */
function environmentsById(
  environments: readonly PublicKnownRuntimeEnvironment[]
): ReadonlyMap<string, PublicKnownRuntimeEnvironment> {
  let index = environmentIndexes.get(environments)
  if (!index) {
    index = new Map(environments.map((environment) => [environment.id, environment]))
    environmentIndexes.set(environments, index)
  }
  return index
}

/**
 * The one writer of pairedDeviceIdByEnvironmentId, run on every root write. Health and transport
 * writes keep the slot's identity: a staged status costs one compare. A catalog write installs a lazy
 * rebuild, so the catalog is read only once a reader resolves it.
 */
export function stagePairedDeviceIds(
  current: PairedDeviceIdState,
  next: PairedDeviceIdState,
  stagedStatuses: readonly HostStatusReplacement[] | undefined
): void {
  const slot = current.pairedDeviceIdByEnvironmentId
  next.pairedDeviceIdByEnvironmentId = slot
  if (next.runtimeEnvironments !== current.runtimeEnvironments || !stagedStatuses) {
    if (
      next.runtimeEnvironments === current.runtimeEnvironments &&
      next.runtimeStatusByEnvironmentId === current.runtimeStatusByEnvironmentId
    ) {
      return
    }
    next.pairedDeviceIdByEnvironmentId = lazyPairings(
      next.runtimeEnvironments,
      next.runtimeStatusByEnvironmentId
    )
    return
  }
  if (!slot.isResolved()) {
    // Why: with no reader yet, keep deferring instead of reading the catalog for a status write.
    next.pairedDeviceIdByEnvironmentId = lazyPairings(
      next.runtimeEnvironments,
      next.runtimeStatusByEnvironmentId
    )
    return
  }
  const pairings = slot.resolve()
  let changed: Map<string, string> | null = null
  for (const [environmentId] of stagedStatuses) {
    const known = pairings.get(environmentId)
    const fromStatus = next.runtimeStatusByEnvironmentId.get(environmentId)?.status?.pairedDeviceId
    // Why: only catalog rows enter the map and catalog writes rebuild it, so a known id needs no row lookup.
    if (fromStatus && fromStatus === known) {
      continue
    }
    const environment = environmentsById(next.runtimeEnvironments).get(environmentId)
    const deviceId = environment
      ? (fromStatus ?? environment.pairedDeviceId) || undefined
      : undefined
    if (known === deviceId) {
      continue
    }
    changed ??= new Map(pairings)
    if (deviceId) {
      changed.set(environmentId, deviceId)
    } else {
      changed.delete(environmentId)
    }
  }
  if (changed) {
    next.pairedDeviceIdByEnvironmentId = resolvedPairings(changed)
  }
}
