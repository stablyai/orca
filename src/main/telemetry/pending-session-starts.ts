import type { EventProps } from '../../shared/telemetry/telemetry-event-classification'
type Event = EventProps<'existing_session_started'>
type Turn = Event['first_turn']
export type Observation = {
  fence?: number
  provider: Event['provider']
  actual?: string | null
  measuring?: boolean
  settled?: Turn
  limited?: boolean
  finish: (turn: Turn, failure?: Event['reason']) => void
}

export const pending = new Map<string, Observation>()
export function flushSessionStarts() {
  for (const observation of pending.values()) {
    observation.finish(observation.settled ?? 'none')
  }
}
