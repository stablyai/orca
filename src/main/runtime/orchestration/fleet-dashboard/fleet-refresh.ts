import type { OrcaRuntimeService } from '../../orca-runtime'
import { listRegisteredHosts } from '../hosts/host-registry'
import { FLEET_HOST_SAMPLE_EVERY_MS } from '../../../../shared/orchestration/fleet-dashboard/fleet-host-resource-history-contract'
import { noteFleetChanged } from './fleet-event-bus'
import { isFleetDashboardOn } from './fleet-dashboard-switch'
import {
  clearFleetHostResourceHistory,
  recordFleetHostSamples
} from './fleet-host-resource-history'

/** Asking every host is the dashboard's one costly read: at most once per window, shared. */
export const FLEET_REFRESH_MIN_MS = 30_000

let last: { atMs: number; at: string } | null = null
let inFlight: Promise<{ refreshedAt: string; skipped: boolean }> | null = null

export function refreshFleetFacts(
  runtime: OrcaRuntimeService,
  nowMs: number = Date.now()
): Promise<{ refreshedAt: string; skipped: boolean }> {
  if (inFlight) {
    return inFlight
  }
  if (last && nowMs - last.atMs < FLEET_REFRESH_MIN_MS) {
    return Promise.resolve({ refreshedAt: last.at, skipped: true })
  }
  inFlight = listRegisteredHosts(runtime, { refresh: 'always' })
    .then((hosts) => {
      const at = new Date()
      last = { atMs: at.getTime(), at: at.toISOString() }
      recordFleetHostSamples(hosts, last.at)
      noteFleetChanged()
      return { refreshedAt: last.at, skipped: false }
    })
    .finally(() => {
      inFlight = null
    })
  return inFlight
}

const samplers = new WeakSet<object>()

/** While the owner has Fleet on, reads every host each 30 s so a host's last hour can be charted. */
export function armFleetHostSampler(runtime: OrcaRuntimeService): void {
  if (samplers.has(runtime)) {
    return
  }
  samplers.add(runtime)
  const tick = () => {
    const timer = setTimeout(() => {
      const sample = isFleetDashboardOn(runtime)
        ? refreshFleetFacts(runtime).then(() => undefined)
        : Promise.resolve(clearFleetHostResourceHistory())
      void sample
        .catch((error) => console.warn('[orchestration] Fleet host sample failed:', error))
        .finally(tick)
    }, FLEET_HOST_SAMPLE_EVERY_MS)
    timer.unref?.()
  }
  tick()
}
