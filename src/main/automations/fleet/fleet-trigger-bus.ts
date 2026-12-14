import type { FleetTriggerEvent, FleetTriggerFact } from '../../../shared/automation-fleet-triggers'

/** A fleet happening, read only when an automation listens for its event. */
export type FleetTriggerSighting = {
  event: FleetTriggerEvent
  read: () => FleetTriggerFact | null
}

type Listener = (sighting: FleetTriggerSighting) => void

const listeners = new Set<Listener>()

export function onFleetTriggerSighting(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function noteFleetTriggerSighting(sighting: FleetTriggerSighting): void {
  for (const listener of listeners) {
    try {
      listener(sighting)
    } catch (error) {
      console.warn('[fleet] a trigger listener failed', sighting.event, error)
    }
  }
}
