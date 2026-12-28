import type { OrchestrationDb } from '../db/orchestration-db'
import { listFleetEvents } from '../db/fleet/fleet-event-store'
import type { FleetStreamMessage } from '#shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { paneSignature, paneStatuses, type ActivityRuntime } from '../dock/worker-dock-activity'
import { subscribeFleetChanges, subscribeFleetEvents } from './fleet-event-bus'

type StatusRuntime = ActivityRuntime & {
  parts: { host: Pick<OrcaRuntimeService['parts']['host'], 'subscribeAgentStatusRowChanges'> }
}

/** Change bursts (a drain step, a quota read) reach a client at most this often. */
export const FLEET_CHANGE_THROTTLE_MS = 1_000

/** Streams new events and ticks to one client; returns the stop. `after` replays what it missed. */
export function subscribeFleetStream(
  db: OrchestrationDb,
  emit: (message: FleetStreamMessage) => void,
  after: number | undefined,
  statuses?: StatusRuntime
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
  // A worker going from working to idle changes no fleet row; its pane's look does (heartbeats don't).
  const seen = new Map<string, string>()
  const stopStatuses = statuses?.parts.host.subscribeAgentStatusRowChanges((pane) => {
    const next = paneSignature(paneStatuses(statuses, pane), Date.now())
    if (seen.get(pane) !== next) {
      seen.set(pane, next)
      tickSoon()
    }
  })
  return () => {
    stopEvents()
    stopChanges()
    stopStatuses?.()
    if (tickTimer) {
      clearTimeout(tickTimer)
    }
  }
}
