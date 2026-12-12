import type { OrchestrationDb } from '../db/orchestration-db'
import { listFleetEvents } from '../db/fleet/fleet-event-store'
import type { FleetStreamMessage } from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import { subscribeFleetChanges, subscribeFleetEvents } from './fleet-event-bus'

/** Change bursts (a drain step, a quota read) reach a client at most this often. */
export const FLEET_CHANGE_THROTTLE_MS = 1_000

/** Streams new events and ticks to one client; returns the stop. `after` replays what it missed. */
export function subscribeFleetStream(
  db: OrchestrationDb,
  emit: (message: FleetStreamMessage) => void,
  after: number | undefined
): () => void {
  let revision = listFleetEvents(db, { limit: 1 })[0]?.id ?? 0
  emit({ type: 'ready', revision })
  if (after !== undefined && after < revision) {
    const missed = listFleetEvents(db, { limit: 200, after }).toReversed()
    emit({ type: 'changed', revision, events: missed })
  }
  let tickTimer: ReturnType<typeof setTimeout> | null = null
  const tickSoon = () => {
    if (tickTimer) {
      return
    }
    tickTimer = setTimeout(() => {
      tickTimer = null
      emit({ type: 'tick', revision })
    }, FLEET_CHANGE_THROTTLE_MS)
    tickTimer.unref?.()
  }
  const stopEvents = subscribeFleetEvents((event) => {
    revision = event.id
    emit({ type: 'changed', revision, events: [event] })
  })
  const stopChanges = subscribeFleetChanges(tickSoon)
  return () => {
    stopEvents()
    stopChanges()
    if (tickTimer) {
      clearTimeout(tickTimer)
    }
  }
}
