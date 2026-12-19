import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import {
  isRuntimeHostContactRevoked,
  lastVerifiedRuntimeStatus,
  type RuntimeEnvironmentStatus
} from '../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { FLEET_DASHBOARD_RUNTIME_CAPABILITY } from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import { WORKER_JOIN_CAPABILITY } from '../../../../shared/orchestration/worker-join/worker-join-contract'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { selectActiveUsageHostId } from '../status-bar/host-usage/host-usage-active-host'

/** What a paired server offers here: nothing, its fleet, or its fleet and worker join. */
export type FleetOffer = 'none' | 'fleet' | 'join'

export function fleetOffer(entry: RuntimeEnvironmentStatus | undefined): FleetOffer {
  const status = isRuntimeHostContactRevoked(entry) ? null : lastVerifiedRuntimeStatus(entry)
  const capabilities = status?.capabilities ?? []
  if (!capabilities.includes(FLEET_DASHBOARD_RUNTIME_CAPABILITY)) {
    return 'none'
  }
  return capabilities.includes(WORKER_JOIN_CAPABILITY) ? 'join' : 'fleet'
}

/** A coordinator this client reads a fleet from; label null is this computer. */
export type FleetCoordinatorRef = { key: string; target: RuntimeClientTarget; label: string | null }

export function fleetTargetKey(target: RuntimeClientTarget): string {
  return target.kind === 'local' ? 'local' : `env:${target.environmentId}`
}

/** This computer while its own Fleet is on, then every paired server that advertises its fleet. */
export function useAvailableFleetCoordinators(): FleetCoordinatorRef[] {
  const localOn = useAppStoreFields(
    ['settings'],
    (s) => s.settings?.experimentalFleetDashboard === true
  )
  const environments = useAppStoreFields(['runtimeEnvironments'], (s) => s.runtimeEnvironments)
  const statuses = useRuntimeStatusByEnvironmentId()
  return useMemo(() => {
    const list: FleetCoordinatorRef[] = localOn
      ? [{ key: 'local', target: { kind: 'local' }, label: null }]
      : []
    for (const environment of environments) {
      if (fleetOffer(statuses.get(environment.id)) !== 'none') {
        const target: RuntimeClientTarget = { kind: 'environment', environmentId: environment.id }
        list.push({ key: fleetTargetKey(target), target, label: environment.name })
      }
    }
    return list
  }, [environments, localOn, statuses])
}

/** The available coordinators; the one the page was opened for is always listed. */
export function useFleetCoordinators(opened: FleetCoordinatorRef): FleetCoordinatorRef[] {
  const list = useAvailableFleetCoordinators()
  return useMemo(
    () => (list.some((c) => c.key === opened.key) ? list : [opened, ...list]),
    [list, opened]
  )
}

/** What a plain open of Fleet shows: the host the focused workspace runs on, when that host
 *  offers its fleet; otherwise this computer. */
export function useDefaultFleetRequest(): { target: RuntimeClientTarget; label?: string } {
  const focusedHostId = useAppStore(selectActiveUsageHostId)
  const environments = useAppStoreFields(['runtimeEnvironments'], (s) => s.runtimeEnvironments)
  const statuses = useRuntimeStatusByEnvironmentId()
  const parsed = parseExecutionHostId(focusedHostId)
  if (parsed?.kind === 'runtime' && fleetOffer(statuses.get(parsed.environmentId)) !== 'none') {
    const target: RuntimeClientTarget = { kind: 'environment', environmentId: parsed.environmentId }
    const label = environments.find((e) => e.id === parsed.environmentId)?.name
    return label ? { target, label } : { target }
  }
  return { target: { kind: 'local' } }
}

/** Where to ask a host for its own agents: the coordinator itself, or a worker this client is
 *  paired with too (always so when this computer is the coordinator); null when it cannot ask.
 *  A remote coordinator's worker ids are that coordinator's own pairings, not this client's,
 *  and the coordinator forwards no calls to its workers, so those rows show the snapshot only. */
export function hostAgentsTarget(
  coordinator: RuntimeClientTarget,
  hostId: string,
  pairedIds: ReadonlySet<string>
): RuntimeClientTarget | null {
  if (hostId === 'local') {
    return coordinator
  }
  return coordinator.kind === 'local' && pairedIds.has(hostId)
    ? { kind: 'environment', environmentId: hostId }
    : null
}

/** The servers this client is paired with, by id. */
export function usePairedEnvironmentIds(): ReadonlySet<string> {
  const environments = useAppStoreFields(['runtimeEnvironments'], (s) => s.runtimeEnvironments)
  return useMemo(() => new Set(environments.map((e) => e.id)), [environments])
}
