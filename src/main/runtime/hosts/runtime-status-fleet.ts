import {
  FLEET_DASHBOARD_RUNTIME_CAPABILITY,
  FLEET_HOST_MEMORY_RUNTIME_CAPABILITY
} from '../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import { FLEET_HISTORY_RUNTIME_CAPABILITY } from '../../../shared/orchestration/fleet-dashboard/fleet-history-contract'
import { FLEET_HOST_RESOURCE_HISTORY_RUNTIME_CAPABILITY } from '../../../shared/orchestration/fleet-dashboard/fleet-host-resource-history-contract'
import { FLEET_HOST_RECLAIM_RUNTIME_CAPABILITY } from '../../../shared/orchestration/fleet-dashboard/fleet-host-reclaim-contract'
import { WORKER_JOIN_CAPABILITY } from '../../../shared/orchestration/worker-join/worker-join-contract'
import type { RuntimeCapability } from '../../../shared/remote-runtime/protocol/protocol-version'
import { workerFleetOn } from '../orchestration/federation/worker-fleet-switch'
import { readHostIncarnation } from './host-incarnation'
import { darkSwitchRuntimeCapabilities } from '../construction/dark-switch-runtime-capabilities'

export type FleetSettings =
  | { experimentalFleetDashboard?: boolean; experimentalWorkerFleet?: boolean }
  | undefined

/** The fleet's capabilities as bits, for the status cache key. */
export function fleetCapabilitiesMask(settings: FleetSettings): number {
  return (
    (settings?.experimentalFleetDashboard === true ? 1 : 0) |
    (workerFleetOn(() => settings) ? 2 : 0)
  )
}

/** The phone shows its Fleet screen only for a coordinator whose owner turned the page on; join links
 *  and joinable pools are offered only while the worker fleet is on. */
export function fleetRuntimeCapabilities(settings: FleetSettings): RuntimeCapability[] {
  return [
    ...(settings?.experimentalFleetDashboard === true
      ? [
          FLEET_DASHBOARD_RUNTIME_CAPABILITY,
          FLEET_HOST_MEMORY_RUNTIME_CAPABILITY,
          FLEET_HOST_RECLAIM_RUNTIME_CAPABILITY,
          FLEET_HISTORY_RUNTIME_CAPABILITY,
          FLEET_HOST_RESOURCE_HISTORY_RUNTIME_CAPABILITY
        ]
      : []),
    ...(workerFleetOn(() => settings) ? [WORKER_JOIN_CAPABILITY] : [])
  ]
}

/** Capabilities a setting or dark switch turns on. */
export function switchedRuntimeCapabilities(settings: FleetSettings): RuntimeCapability[] {
  return [...darkSwitchRuntimeCapabilities(), ...fleetRuntimeCapabilities(settings)]
}

export function hostIncarnationField(): { hostIncarnation?: string } {
  const hostIncarnation = readHostIncarnation()
  return hostIncarnation ? { hostIncarnation } : {}
}
