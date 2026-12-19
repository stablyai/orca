import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { fleetOffer, fleetTargetKey } from './fleet-coordinators'
import type { HostRunRegistryFacts } from '../../../../shared/execution-host/host-run-location'
import type { HostListResult } from '../../../../shared/orchestration/hosts/host-registry-contract'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'

/** A host as a coordinator this client reads registers it; `environmentId` is that coordinator's id for it. */
export type FleetRegistryHit = {
  facts: HostRunRegistryFacts
  coordinator: RuntimeClientTarget
  environmentId: string
}

/** Local coordinator ids are this client's own ids; a paired coordinator's are matched by installation. */
export type FleetHostRegistryIndex = {
  byEnvironmentId: ReadonlyMap<string, FleetRegistryHit>
  byInstallationId: ReadonlyMap<string, FleetRegistryHit>
}

const EMPTY: FleetHostRegistryIndex = { byEnvironmentId: new Map(), byInstallationId: new Map() }
const REFRESH_MS = 60_000

let index = EMPTY
let readKey = ''
let readAt = 0
let readFrom: readonly RuntimeClientTarget[] = []
let reading: Promise<void> | null = null
const listeners = new Set<() => void>()

function publish(next: FleetHostRegistryIndex): void {
  index = next
  for (const listener of listeners) {
    listener()
  }
}

async function readCoordinator(
  coordinator: RuntimeClientTarget
): Promise<{ coordinator: RuntimeClientTarget; hosts: HostListResult['hosts'] }> {
  try {
    const result = await callRuntimeRpc<HostListResult>(
      coordinator,
      'orchestration.hostList',
      {},
      { background: true }
    )
    return { coordinator, hosts: result.hosts }
  } catch {
    // A coordinator that cannot answer now adds nothing; the chip keeps the host's own name and kind.
    return { coordinator, hosts: [] }
  }
}

async function readAll(coordinators: readonly RuntimeClientTarget[]): Promise<void> {
  const byEnvironmentId = new Map<string, FleetRegistryHit>()
  const byInstallationId = new Map<string, FleetRegistryHit>()
  for (const { coordinator, hosts } of await Promise.all(coordinators.map(readCoordinator))) {
    for (const host of hosts) {
      const hit: FleetRegistryHit = {
        facts: { hostClass: host.hostClass, labels: host.labels, trust: host.trust },
        coordinator,
        environmentId: host.environmentId
      }
      if (coordinator.kind === 'local') {
        byEnvironmentId.set(host.environmentId, hit)
      }
      const installationId = host.facts?.installationId
      if (installationId && !byInstallationId.has(installationId)) {
        byInstallationId.set(installationId, hit)
      }
    }
  }
  publish({ byEnvironmentId, byInstallationId })
}

function refresh(coordinators: readonly RuntimeClientTarget[]): void {
  const key = coordinators.map(fleetTargetKey).join('|')
  if (reading || (key === readKey && Date.now() - readAt < REFRESH_MS)) {
    return
  }
  readKey = key
  readAt = Date.now()
  readFrom = coordinators
  if (coordinators.length === 0) {
    publish(EMPTY)
    return
  }
  reading = readAll(coordinators).finally(() => {
    reading = null
  })
}

/** Reads the registries again now, as after a host was removed, instead of within the minute. */
export function rereadFleetHostRegistry(): void {
  readAt = 0
  if (reading) {
    void reading.then(() => refresh(readFrom))
    return
  }
  refresh(readFrom)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The fleets this client can read: this computer's while its Fleet is on, and every paired
 *  server advertising one. Empty while the fleet switch is off, so nothing is asked. */
function useReadableCoordinators(enabled: boolean): RuntimeClientTarget[] {
  const localOn = useAppStoreFields(
    ['settings'],
    (s) => s.settings?.experimentalFleetDashboard === true
  )
  const environments = useAppStoreFields(['runtimeEnvironments'], (s) => s.runtimeEnvironments)
  const statuses = useRuntimeStatusByEnvironmentId()
  return useMemo(() => {
    if (!enabled) {
      return []
    }
    const list: RuntimeClientTarget[] = localOn ? [{ kind: 'local' }] : []
    for (const environment of environments) {
      if (fleetOffer(statuses.get(environment.id)) !== 'none') {
        list.push({ kind: 'environment', environmentId: environment.id })
      }
    }
    return list
  }, [enabled, environments, localOn, statuses])
}

/** The coordinators' host registries, re-read at most once a minute while a chip shows. */
export function useFleetHostRegistry(enabled: boolean): FleetHostRegistryIndex {
  const coordinators = useReadableCoordinators(enabled)
  useEffect(() => {
    refresh(coordinators)
    if (coordinators.length === 0) {
      return
    }
    return installWindowVisibilityInterval({
      run: () => refresh(coordinators),
      intervalMs: REFRESH_MS,
      slowWhileUnfocused: true
    })
  }, [coordinators])
  const read = useSyncExternalStore(
    subscribe,
    () => index,
    () => index
  )
  return enabled ? read : EMPTY
}
