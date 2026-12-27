import {
  agentSessionFailureFact,
  providerDiagnostic
} from '../../../../shared/agent-session/failures/agent-session-failure'
import { usageLimitResetsAt } from '../../../../shared/agent-session/failures/agent-session-usage-limit'
import {
  codexUsageLimitFromSnapshot,
  type CodexRolloutRateLimitsSnapshot
} from '../../../../shared/agent-hook-listener/providers/codex/codex-turn-transcript'
import {
  readCodexErrorAdditionalDetails,
  readCodexErrorInfo,
  readCodexErrorMessage
} from '../../app-server/codex-structured-thread-facts'

const RATE_LIMITS_UPDATED = 'notification:account/rateLimits/updated'
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const DAY_MS = 24 * 60 * 60 * 1000
/** Codex's error text: "try again at 3:05 PM." today, else "try again at Jan 2nd, 2027 3:05 PM.",
 *  in its own local time and to the minute. */
const TRY_AGAIN_AT =
  /\btry again at (?:([a-z]{3}) (\d{1,2})(?:st|nd|rd|th), (\d{4}) )?(\d{1,2}):(\d{2}) ([ap]m)\./i

/** The reset Codex's error text names; undefined unless it reads exactly as a time still to come. */
export function codexUsageLimitResetFromText(
  text: string,
  now: number,
  failureAt = now
): number | undefined {
  const match = TRY_AGAIN_AT.exec(text)
  if (!match) {
    return undefined
  }
  const [, monthName, dayText, yearText, hourText, minuteText, meridiem] = match
  const hour = Number(hourText)
  const minute = Number(minuteText)
  if (hour < 1 || hour > 12 || minute > 59) {
    return undefined
  }
  const failureDate = new Date(failureAt)
  const month = monthName ? MONTHS.indexOf(monthName.toLowerCase()) : failureDate.getMonth()
  const day = dayText ? Number(dayText) : failureDate.getDate()
  const year = yearText ? Number(yearText) : failureDate.getFullYear()
  if (month < 0) {
    return undefined
  }
  const localHour = (hour % 12) + (meridiem.toLowerCase() === 'pm' ? 12 : 0)
  const wall = Date.UTC(year, month, day, localHour, minute)
  const offsets = new Set([
    new Date(wall - DAY_MS).getTimezoneOffset(),
    new Date(wall + DAY_MS).getTimezoneOffset()
  ])
  let reset = Infinity
  for (const offset of offsets) {
    const at = new Date(wall + offset * 60_000)
    if (
      at.getFullYear() !== year ||
      at.getMonth() !== month ||
      at.getDate() !== day ||
      at.getHours() !== localHour ||
      at.getMinutes() !== minute
    ) {
      continue
    }
    // The text drops seconds. Resolve the minute at failure time so replay cannot choose a later fold.
    const minuteEnd = at.getTime() + 60_000
    if (minuteEnd > failureAt) {
      reset = Math.min(reset, minuteEnd)
    }
  }
  return reset > now ? usageLimitResetsAt(reset, now) : undefined
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? { ...value } : null
}

export class CodexUsageLimits {
  private snapshot: CodexRolloutRateLimitsSnapshot = {}

  constructor(
    private readonly now: () => number = Date.now,
    /** Codex's text names a time in its own zone: read it only when that zone is this machine's. */
    private readonly localClock = false
  ) {}

  /** Consume usage reports without journaling them as generic frames. */
  observe(kind: string, payload: unknown): boolean {
    if (kind !== RATE_LIMITS_UPDATED) {
      if (kind === 'notification:account/updated') {
        this.snapshot = {}
      }
      return false
    }
    const update = record(record(payload)?.rateLimits)
    if (!update || (update.limitId != null && update.limitId !== 'codex')) {
      return true
    }
    for (const position of ['primary', 'secondary'] as const) {
      const raw = record(update[position])
      if (raw) {
        this.snapshot[position] = {
          ...this.snapshot[position],
          ...('usedPercent' in raw && { usedPercent: raw.usedPercent }),
          ...('resetsAt' in raw && { resetsAt: raw.resetsAt }),
          ...('windowDurationMins' in raw && { minutes: raw.windowDurationMins })
        }
      } else if (update[position] === null) {
        this.snapshot[position] = null
      }
    }
    if (update.planType != null) {
      this.snapshot.planType = update.planType
    }
    if (update.rateLimitReachedType !== undefined) {
      this.snapshot.reached = update.rateLimitReachedType
    }
    return true
  }

  /** Everything reported so far; Codex sends only what changed. */
  get reported(): CodexRolloutRateLimitsSnapshot {
    return { ...this.snapshot }
  }

  failure(payload: unknown, failureAt?: number) {
    const info = readCodexErrorInfo(payload)
    if (info?.error !== 'usageLimitExceeded') {
      return null
    }
    const message = readCodexErrorMessage(payload)
    const additional = readCodexErrorAdditionalDetails(payload)
    const text = [message, additional && additional !== message ? additional : null]
      .filter((part): part is string => part !== null)
      .join('\n')
    const now = this.now()
    const limit = codexUsageLimitFromSnapshot(
      this.snapshot,
      now,
      this.localClock ? codexUsageLimitResetFromText(text, now, failureAt) : undefined
    )
    return agentSessionFailureFact('usageLimitReached', {
      ...(limit ? { usageLimit: limit } : {}),
      detail: providerDiagnostic(text, 'person')
    })
  }
}
