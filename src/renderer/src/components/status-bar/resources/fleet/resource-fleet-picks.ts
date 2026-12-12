import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { groupFleetWorkers } from '../../../../../../shared/orchestration/fleet-dashboard/fleet-worker-groups'
import type {
  FleetHost,
  FleetPool
} from '../../../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import type { ResourceFleet } from './use-resource-fleets'

/** A fleet worker or pool in the Resources host picker; never an ExecutionHostId. */
export type FleetPickKey = `fleet:${string}`
export type ResourceHostKey = ExecutionHostId | FleetPickKey

type PickBase = { key: FleetPickKey; fleet: ResourceFleet; coordinatorHostId: ExecutionHostId }

export type ResourceFleetPick =
  | (PickBase & { kind: 'worker'; host: FleetHost; pool: string | null })
  | (PickBase & { kind: 'pool'; name: string; pool: FleetPool | null; members: FleetHost[] })

export function isFleetPickKey(value: string): value is FleetPickKey {
  return value.startsWith('fleet:')
}

export function fleetCoordinatorHostId(fleet: ResourceFleet): ExecutionHostId {
  const target = fleet.ref.target
  return target.kind === 'environment'
    ? toRuntimeExecutionHostId(target.environmentId)
    : LOCAL_EXECUTION_HOST_ID
}

function fleetPickKey(fleet: ResourceFleet, rest: string): FleetPickKey {
  return `fleet:${fleet.ref.key}/${rest}`
}

/** Each coordinator's machines, then its pools, each pool followed by its members. */
export function resourceFleetPicks(fleets: readonly ResourceFleet[]): ResourceFleetPick[] {
  const picks: ResourceFleetPick[] = []
  for (const fleet of fleets) {
    const base = { fleet, coordinatorHostId: fleetCoordinatorHostId(fleet) }
    const tree = groupFleetWorkers(fleet.snapshot.hosts.items, fleet.snapshot.pools.items, [])
    for (const group of tree.machines) {
      for (const entry of group.entries) {
        picks.push({
          ...base,
          key: fleetPickKey(fleet, entry.host.environmentId),
          kind: 'worker',
          host: entry.host,
          pool: null
        })
      }
    }
    for (const group of tree.pooled) {
      const members = group.entries.map((entry) => entry.host)
      picks.push({
        ...base,
        key: fleetPickKey(fleet, `pool/${group.label}`),
        kind: 'pool',
        name: group.label,
        pool: fleet.snapshot.pools.items.find((p) => p.pool.name === group.label) ?? null,
        members
      })
      for (const member of members) {
        picks.push({
          ...base,
          key: fleetPickKey(fleet, member.environmentId),
          kind: 'worker',
          host: member,
          pool: group.label
        })
      }
    }
  }
  return picks
}

/** The fleet a picked host belongs to: the coordinator itself or one of its workers or pools. */
export function fleetOfPick(
  key: ResourceHostKey,
  fleets: readonly ResourceFleet[],
  picks: readonly ResourceFleetPick[]
): ResourceFleet | null {
  if (isFleetPickKey(key)) {
    return picks.find((pick) => pick.key === key)?.fleet ?? null
  }
  return fleets.find((fleet) => fleetCoordinatorHostId(fleet) === key) ?? null
}

/** A fleet's worker hosts, machines and pool members alike, once each. */
export function fleetWorkerHosts(
  picks: readonly ResourceFleetPick[],
  fleet: ResourceFleet
): FleetHost[] {
  const seen = new Map<string, FleetHost>()
  for (const pick of picks) {
    if (pick.fleet === fleet && pick.kind === 'worker') {
      seen.set(pick.host.environmentId, pick.host)
    }
  }
  return [...seen.values()]
}
