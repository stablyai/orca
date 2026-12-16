import { asRecord } from './session-record-fields'

const MAX_DATE_MS = 8_640_000_000_000_000

export function timestampMs(value: unknown): number {
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : Number.NaN
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return Number.NaN
  }
  return value > 1_000_000_000_000 ? value : value * 1000
}

// History indexing also uses timestampMs to admit ID evidence without serializing a Date.
export function dateTimestampMs(value: unknown): number {
  const ms = timestampMs(value)
  return ms <= MAX_DATE_MS ? ms : Number.NaN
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
  const parsed = dateTimestampMs(rawValue)
  if (!Number.isFinite(parsed)) {
    return null
  }
  return new Date(parsed).toISOString()
}
