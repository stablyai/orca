import type { RegisteredHost } from '../../../../shared/orchestration/hosts/host-registry-contract'
import {
  FLEET_HOST_SAMPLE_EVERY_MS,
  FLEET_HOST_SAMPLES_KEPT,
  fleetHostResourceSample,
  type FleetHostResourceHistory,
  type FleetHostResourceSample,
  type SampledFleetHost
} from '../../../../shared/orchestration/fleet-dashboard/fleet-host-resource-history-contract'

const rings = new Map<string, FleetHostResourceSample[]>()

/** Keeps each host's last hour. A host not live, or whose facts this round did not refresh (a failed
 *  probe, a pool member not ready), adds no sample, so the chart shows a gap, not its old facts again. */
export function recordFleetHostSamples(
  hosts: readonly (SampledFleetHost & Pick<RegisteredHost, 'leaseState'>)[],
  at: string
): void {
  const atMs = Date.parse(at)
  for (const host of hosts) {
    const observedMs = Date.parse(host.facts?.observedAt ?? '')
    const stale = !(observedMs >= atMs - FLEET_HOST_SAMPLE_EVERY_MS)
    if ((host.leaseState !== null && host.leaseState !== 'live') || stale) {
      continue
    }
    const ring = rings.get(host.environmentId) ?? []
    ring.push(fleetHostResourceSample(host, at))
    if (ring.length > FLEET_HOST_SAMPLES_KEPT) {
      ring.splice(0, ring.length - FLEET_HOST_SAMPLES_KEPT)
    }
    rings.set(host.environmentId, ring)
  }
}

export function readFleetHostResourceHistory(environmentId: string): FleetHostResourceHistory {
  return { everyMs: FLEET_HOST_SAMPLE_EVERY_MS, samples: [...(rings.get(environmentId) ?? [])] }
}

export function clearFleetHostResourceHistory(): void {
  rings.clear()
}
