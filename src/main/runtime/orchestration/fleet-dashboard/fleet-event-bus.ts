import type { OrchestrationDb } from '../db/orchestration-db'
import { insertFleetEvent } from '../db/fleet/fleet-event-store'
import type {
  FleetEvent,
  FleetEventInput
} from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'

type Listener = (event: FleetEvent) => void

const listeners = new Set<Listener>()

/** Records an event and tells open dashboards; a failed write never fails the caller's step. */
export function recordFleetEvent(db: OrchestrationDb, input: FleetEventInput): void {
  let event: FleetEvent | null
  try {
    event = insertFleetEvent(db, input)
  } catch (error) {
    console.warn('[fleet] could not record an event', input.kind, error)
    return
  }
  if (!event) {
    return
  }
  for (const listener of listeners) {
    try {
      listener(event)
    } catch (error) {
      console.warn('[fleet] an event listener failed', error)
    }
  }
}

export function subscribeFleetEvents(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const changeListeners = new Set<() => void>()

/** Something the snapshot shows changed without an event (a quota read landed, a drain step):
 *  open dashboards re-read. */
export function noteFleetChanged(): void {
  for (const listener of changeListeners) {
    try {
      listener()
    } catch (error) {
      console.warn('[fleet] a change listener failed', error)
    }
  }
}

export function subscribeFleetChanges(listener: () => void): () => void {
  changeListeners.add(listener)
  return () => changeListeners.delete(listener)
}
