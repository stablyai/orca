import type { Measurement } from './session-account-measurement'
import { createHash } from 'node:crypto'
import type { sessionStartStore } from './client'
import type { EventProps } from '../../shared/telemetry/telemetry-event-classification'
type Event = EventProps<'existing_session_started'>
type Turn = Event['first_turn']
export type Observation = {
  fence?: number
  provider: Event['provider']
  actual?: string | null
  measurementReason?: Measurement['reason']
  running?: boolean
  measuring?: boolean
  settled?: Turn
  limited?: boolean
  finish: (turn?: Turn, failure?: Event['reason']) => void
}

export const pending = new Map<string, Observation>()
export function flushSessionStarts() {
  for (const observation of pending.values()) {
    observation.finish()
  }
}

export function claimMismatch(store: ReturnType<typeof sessionStartStore>, key: string) {
  const telemetry = store?.getSettings().telemetry
  if (!store || !telemetry?.installId) {
    return false
  }
  const day = Math.floor(Date.now() / 86_400_000)
  const previous = telemetry.sessionMismatchDay
  const hashes = previous?.day === day ? previous.hashes : []
  const hash = createHash('sha256')
    .update(JSON.stringify([telemetry.installId, day, key]))
    .digest('hex')
  if (hashes.length >= 512 || hashes.includes(hash)) {
    return false
  }
  store.updateSettings({
    telemetry: { ...telemetry, sessionMismatchDay: { day, hashes: [...hashes, hash] } }
  })
  return true
}
