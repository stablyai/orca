import type { Timestamp } from '../contracts'

// The pause lives in the machine's blocked_reason, so it survives a restart and already stops claims.
const PREFIX = 'subscription usage limit until '
const UNKNOWN_RESET_MS = 60 * 60_000
// The zone suffix is optional so pauses written before it still read back.
const PAUSE = new RegExp(
  `^${PREFIX}(\\S+)(?: \\(\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2} ([^()\\s]+)\\))?$`
)

export type UsagePause = { until: Timestamp; zone?: string }

/** The reset as a wall time in `zone`, or null if the zone is unknown to this machine. */
function wallTime(instant: number, zone: string): string | null {
  try {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
      })
        .formatToParts(instant)
        .map((part) => [part.type, part.value])
    )
    return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`
  } catch {
    return null
  }
}

export function usageLimitPause(resetsAt: Timestamp | null, now: Date, zone?: string): string {
  const reset = Date.parse(resetsAt ?? '')
  const until = reset > now.getTime() ? reset : now.getTime() + UNKNOWN_RESET_MS
  const local = zone ? wallTime(until, zone) : null
  return `${PREFIX}${new Date(until).toISOString()}${local ? ` (${local} ${zone})` : ''}`
}

/** The reset instant and zone a pause carries, or null if the reason is not a pause. */
export function readUsagePause(blockedReason: string | null): UsagePause | null {
  const match = PAUSE.exec(blockedReason ?? '')
  if (!match || Number.isNaN(Date.parse(match[1]!))) {
    return null
  }
  return match[2] ? { until: match[1]!, zone: match[2] } : { until: match[1]! }
}

/** The pause while it has not yet reset, or null. */
export function activeUsagePause(blockedReason: string | null, now: Date): string | null {
  const pause = readUsagePause(blockedReason)
  return pause && Date.parse(pause.until) > now.getTime() ? blockedReason : null
}
