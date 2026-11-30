import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { getPairedDeviceIdsByEnvironment } from '../../../../../shared/workspace-view/workspace-creator-visibility'
import type { HostStatusReplacement } from './host-status-transaction-draft'

export type PairedDeviceIdState = {
  runtimeEnvironments: readonly PublicKnownRuntimeEnvironment[]
  runtimeStatusByEnvironmentId: Map<string, RuntimeEnvironmentStatus>
  pairedDeviceIdByEnvironmentId: ReadonlyMap<string, string>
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

function samePairings(previous: ReadonlyMap<string, string>, next: ReadonlyMap<string, string>) {
  if (previous.size !== next.size) {
    return false
  }
  for (const [environmentId, deviceId] of next) {
    if (previous.get(environmentId) !== deviceId) {
      return false
    }
  }
  return true
}

/**
 * The one writer of pairedDeviceIdByEnvironmentId, run on every root write. Health and transport
 * writes keep the map's identity: a staged status costs one compare, and only catalog writes rebuild.
 */
export function stagePairedDeviceIds(
  current: PairedDeviceIdState,
  next: PairedDeviceIdState,
  stagedStatuses: readonly HostStatusReplacement[] | undefined
): void {
  const pairings = current.pairedDeviceIdByEnvironmentId
  next.pairedDeviceIdByEnvironmentId = pairings
  if (next.runtimeEnvironments !== current.runtimeEnvironments || !stagedStatuses) {
    if (
      next.runtimeEnvironments === current.runtimeEnvironments &&
      next.runtimeStatusByEnvironmentId === current.runtimeStatusByEnvironmentId
    ) {
      return
    }
    const rebuilt = getPairedDeviceIdsByEnvironment(
      next.runtimeEnvironments,
      next.runtimeStatusByEnvironmentId
    )
    if (!samePairings(pairings, rebuilt)) {
      next.pairedDeviceIdByEnvironmentId = rebuilt
    }
    return
  }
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
    next.pairedDeviceIdByEnvironmentId = changed
  }
}
