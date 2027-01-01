import { timestampMs } from '../../parsing/session-record-time'

// Keep numeric ordering for intent matching. Only calendar dates belong on the timeline.
export function museOrderingMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 1e14) {
    return Math.floor(value / 1000)
  }
  const parsed = timestampMs(value)
  return Number.isFinite(parsed) ? parsed : null
}
