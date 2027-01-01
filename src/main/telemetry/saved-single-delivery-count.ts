import type { TelemetrySettings } from '#shared/telemetry/telemetry-settings-types'

export function readSavedSingleCount(
  saved: TelemetrySettings | undefined,
  name: string,
  today: number
): number {
  const entry = saved?.eventDeliverySingleCounts?.[name]
  return entry &&
    typeof entry === 'object' &&
    Number.isInteger(entry.day) &&
    entry.day === today &&
    Number.isInteger(entry.count) &&
    entry.count > 0
    ? entry.count
    : 0
}
