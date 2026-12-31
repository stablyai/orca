import type { AppUpdateOutcome } from '#shared/telemetry/schemas/telemetry-app-event-schemas'
import { setUpdaterOutcomeSink } from '../updater/lifecycle/updater-state'

type TrackUpdaterEvent = (name: 'app_update_outcome', props: AppUpdateOutcome) => boolean

let boundTrack: TrackUpdaterEvent | null = null

export function bindUpdaterTelemetrySession(trackEvent: TrackUpdaterEvent | null): void {
  boundTrack = trackEvent
  setUpdaterOutcomeSink(trackEvent ? (outcome) => void recordAppUpdateOutcome(outcome) : null)
}

export function recordAppUpdateOutcome(outcome: AppUpdateOutcome): boolean {
  try {
    return boundTrack?.('app_update_outcome', outcome) ?? false
  } catch {
    return false
  }
}
