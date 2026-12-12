import type { OrcaRuntimeService } from '../../orca-runtime'
import { listRegisteredHosts } from '../hosts/host-registry'
import { noteFleetChanged } from './fleet-event-bus'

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
    .then(() => {
      const at = new Date()
      last = { atMs: at.getTime(), at: at.toISOString() }
      noteFleetChanged()
      return { refreshedAt: last.at, skipped: false }
    })
    .finally(() => {
      inFlight = null
    })
  return inFlight
}
