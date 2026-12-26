import type { FleetHost } from '../../../src/shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import {
  fleetHostResourceSample,
  type FleetHostResourceSample,
  type SampledFleetHost
} from '../../../src/shared/orchestration/fleet-dashboard/fleet-host-resource-history-contract'
import type { HostMemoryRead } from './use-mobile-fleet-host-memory'

/** Every paired computer and the hosts its Fleet lists, or one paired computer on its own. */
export type WorkspaceUsageScope = { kind: 'all' } | { kind: 'host'; hostId: string }

/** A host the usage page lists; `read` is null when it is known unreachable and not asked. */
export type WorkspaceUsageTarget = {
  key: string
  name: string
  /** The paired computer a fleet host is read through; null for that computer itself. */
  via: string | null
  /** The host's Orca installation, so a host reached two ways is listed once; null when unknown. */
  identity: string | null
  read: HostMemoryRead | null
  /** Its CPU, memory, disk and worker slots as its coordinator last read them; null without Fleet. */
  sample: FleetHostResourceSample | null
  /** Where its last hour is read: the paired computer and the fleet host id there. */
  history: { computerId: string; host: string } | null
}

type ListedFleetHost = Pick<FleetHost, 'name' | 'leaseState'> & SampledFleetHost

function sampleOf(host: ListedFleetHost | undefined): FleetHostResourceSample | null {
  return host?.facts?.resources ? fleetHostResourceSample(host, host.facts.observedAt) : null
}

/** A paired computer as the usage page reads it: whether it answers, and its Fleet when it has one. */
export type WorkspaceUsageComputer = {
  id: string
  name: string
  connected: boolean
  /** Its Orca installation id, as its status reports it; null until known. */
  installationId: string | null
  /** Its fleet hosts, when its Fleet reports usage per host; null otherwise. */
  fleetHosts: readonly ListedFleetHost[] | null
}

/** The hosts one paired computer adds to the usage page in `scope`. */
export function workspaceUsageTargets(
  scope: WorkspaceUsageScope,
  computer: WorkspaceUsageComputer
): WorkspaceUsageTarget[] {
  if (scope.kind === 'host' && scope.hostId !== computer.id) {
    return []
  }
  const own: WorkspaceUsageTarget = {
    key: `${computer.id}:own`,
    name: computer.name,
    via: null,
    identity: computer.installationId,
    read: computer.connected ? { route: 'own' } : null,
    sample: sampleOf(computer.fleetHosts?.find((host) => host.environmentId === 'local')),
    history: computer.fleetHosts === null ? null : { computerId: computer.id, host: 'local' }
  }
  if (scope.kind === 'host' || computer.fleetHosts === null) {
    return [own]
  }
  return [
    own,
    ...computer.fleetHosts
      // The coordinator's own row is the computer itself, read above.
      .filter((host) => host.environmentId !== 'local')
      .map((host): WorkspaceUsageTarget => ({
        key: `${computer.id}:fleet:${host.environmentId}`,
        name: host.name,
        via: computer.name,
        identity: host.facts?.installationId ?? null,
        read:
          computer.connected && host.leaseState !== 'left' && host.leaseState !== 'lost'
            ? { route: 'fleet', host: host.environmentId }
            : null,
        sample: sampleOf(host),
        history: { computerId: computer.id, host: host.environmentId }
      }))
  ]
}

/** Each host once: a paired computer as itself, never again as another coordinator's fleet host. */
export function withoutDuplicateHosts<T extends Pick<WorkspaceUsageTarget, 'via' | 'identity'>>(
  rows: readonly T[]
): T[] {
  const seen = new Set<string>()
  const keep = (row: T) => {
    if (row.identity === null) {
      return true
    }
    if (seen.has(row.identity)) {
      return false
    }
    seen.add(row.identity)
    return true
  }
  const own = rows.filter((row) => row.via === null && keep(row))
  return rows.filter((row) => (row.via === null ? own.includes(row) : keep(row)))
}
