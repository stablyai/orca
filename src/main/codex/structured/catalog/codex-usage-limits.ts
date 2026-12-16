import {
  agentSessionFailureFact,
  providerDiagnostic
} from '../../../../shared/agent-session/failures/agent-session-failure'
import {
  usageLimitResetsAt,
  type AgentSessionUsageLimit,
  type AgentSessionUsageLimitWindow
} from '../../../../shared/agent-session/failures/agent-session-usage-limit'
import { codexSpentRateLimitWindows } from '../../../../shared/agent-hook-listener/providers/codex/codex-turn-transcript'
import type { CodexRateLimitWindowsSnapshot } from '../../../rate-limits/providers/codex/codex-rate-limit-window-classification'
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

type CodexAccountRateLimits = CodexRateLimitWindowsSnapshot & {
  rateLimitReachedType?: unknown
  planType?: unknown
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? { ...value } : null
}

export class CodexUsageLimits {
  private snapshot: CodexAccountRateLimits = {}

  constructor(
    private readonly now: () => number = Date.now,
    /** Codex's text names a time in its own zone: read it only when that zone is this machine's. */
    private readonly localClock = false
  ) {}

  /** Consume usage reports without journaling them as generic frames. */
  observe(kind: string, payload: unknown): boolean {
    if (kind !== RATE_LIMITS_UPDATED) {
      return false
    }
    const update = record(record(payload)?.rateLimits)
    if (!update) {
      return true
    }
    if (update.limitId == null || update.limitId === 'codex') {
      // Reports may omit unchanged fields.
      this.snapshot = {
        ...this.snapshot,
        ...Object.fromEntries(Object.entries(update).filter(([, value]) => value !== undefined))
      }
    } else if (update.rateLimitReachedType !== undefined) {
      // Other buckets' windows are not the account's, but their reached type names the meter that ran out.
      this.snapshot = { ...this.snapshot, rateLimitReachedType: update.rateLimitReachedType }
    }
    return true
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
    const limit = this.limit(text, failureAt)
    return agentSessionFailureFact('usageLimitReached', {
      ...(limit ? { usageLimit: limit } : {}),
      detail: providerDiagnostic(text, 'person')
    })
  }

  /** All spent windows must reset; report the latest only if every reset is known. */
  private limit(text: string, failureAt: number | undefined): AgentSessionUsageLimit | null {
    const now = this.now()
    const monthlyPlan = this.snapshot.planType === 'free' || this.snapshot.planType === 'go'
    const reported = (
      [
        ['primary', monthlyPlan ? 43200 : 300],
        ['secondary', 10080]
      ] as const
    ).flatMap(([position, fallback]) => {
      const raw = this.snapshot[position]
      if (!raw || typeof raw.usedPercent !== 'number' || !Number.isFinite(raw.usedPercent)) {
        return []
      }
      const duration =
        raw.windowDurationMins === undefined || raw.windowDurationMins === null
          ? fallback
          : raw.windowDurationMins
      const window =
        typeof duration === 'number' && Number.isFinite(duration) && duration > 0
          ? duration >= 43200
            ? undefined
            : duration >= 10080
              ? ('weekly' as const)
              : ('session' as const)
          : undefined
      return [{ window, resetsAt: raw.resetsAt, usedPercent: raw.usedPercent }]
    })
    const spent = codexSpentRateLimitWindows(reported, now)
    const reached = this.snapshot.rateLimitReachedType
    const credits = typeof reached === 'string' && reached.endsWith('credits_depleted')
    const window: AgentSessionUsageLimitWindow | undefined = credits
      ? 'credits'
      : spent.length === 1
        ? spent[0]?.window
        : undefined
    const resets = spent.flatMap((entry) =>
      typeof entry.resetsAt === 'number' ? [entry.resetsAt * 1000] : []
    )
    // Without a full report, the time the error itself names; the report wins when it has one.
    const resetsAt =
      (resets.length > 0 && resets.length === spent.length
        ? usageLimitResetsAt(Math.max(...resets), now)
        : undefined) ??
      (this.localClock ? codexUsageLimitResetFromText(text, now, failureAt) : undefined)
    return window || resetsAt
      ? { ...(window ? { window } : {}), ...(resetsAt ? { resetsAt } : {}) }
      : null
  }
}
