import { asRecord } from './session-record-fields'

const MAX_DATE_MS = 8_640_000_000_000_000

// History identity and title precedence use numeric ordering without requiring a calendar date.
export function orderingTimestampMs(value: unknown): number {
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : Number.NaN
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return Number.NaN
  }
  const milliseconds = value > 1_000_000_000_000 ? value : value * 1000
  // Finite numbers can still exceed Date's range and make transcript ISO serialization throw.
  return milliseconds <= 8_640_000_000_000_000 ? milliseconds : Number.NaN
}

export function isDateTimestamp(ms: number): boolean {
  return Math.abs(ms) <= MAX_DATE_MS
}

export function timestampMs(value: unknown): number {
  const ms = orderingTimestampMs(value)
  return isDateTimestamp(ms) ? ms : Number.NaN
}

export function timeObjectValue(value: unknown, key: string): string | null {
  const record = asRecord(value)
  if (!record) {
    return null
  }
  const rawValue = record[key]
  if (typeof rawValue === 'string') {
    return rawValue
  }
  const parsed = timestampMs(rawValue)
  if (!Number.isFinite(parsed)) {
    return null
  }
  return new Date(parsed).toISOString()
}
