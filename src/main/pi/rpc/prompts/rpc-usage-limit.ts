import {
  agentSessionFailureFact,
  providerDiagnostic,
  type AgentSessionFailureFact
} from '../../../../shared/agent-session/failures/agent-session-failure'
import { usageLimitResetsAt } from '../../../../shared/agent-session/failures/agent-session-usage-limit'

const QUOTA_CODE = /\bAccountQuotaExceeded\b/i
const QUOTA_SIGNAL =
  /\b(?:usage[ _-]?limit[ _-]?(?:reached|exceeded)|usage_limit_reached|usage_limit_exceeded|quota[ _-]?(?:exceeded|reached|has been exhausted)|usage quota)\b/i
const RESET_AT =
  /\b(?:reset|resets|retry|try again)\s+at\s+(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*(Z|([+-])(\d{2}):?(\d{2}))/i

export function piHttpErrorStatus(error: string): number | undefined {
  // Provider SDKs put status in the outer envelope; numbers in the body are not auth evidence.
  const status =
    /^([1-5]\d{2})(?:[ \t:]|$)/.exec(error)?.[1] ??
    /^[^\r\n:()]+ error \(([1-5]\d{2})\):/i.exec(error)?.[1] ??
    /^[^\r\n:()]+: ([1-5]\d{2}):/.exec(error)?.[1]
  return status === undefined ? undefined : Number(status)
}

function resetAtFromText(error: string, now: number): number | undefined {
  const match = RESET_AT.exec(error)
  if (!match) {
    return undefined
  }
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, zone, sign, offH, offM] =
    match
  const year = Number(yearText)
  const month = Number(monthText)
  const day = Number(dayText)
  const hour = Number(hourText)
  const minute = Number(minuteText)
  const second = secondText === undefined ? 0 : Number(secondText)
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) {
    return undefined
  }
  const wall = Date.UTC(year, month - 1, day, hour, minute, second)
  const checked = new Date(wall)
  if (
    checked.getUTCFullYear() !== year ||
    checked.getUTCMonth() !== month - 1 ||
    checked.getUTCDate() !== day
  ) {
    return undefined
  }
  let offsetMs = 0
  if (zone.toUpperCase() !== 'Z') {
    const hours = Number(offH)
    const minutes = Number(offM)
    if (hours > 23 || minutes > 59) {
      return undefined
    }
    offsetMs = (sign === '-' ? -1 : 1) * (hours * 60 + minutes) * 60_000
  }
  return usageLimitResetsAt(wall - offsetMs, now)
}

export function piUsageLimitFailure(
  error: string,
  now: number = Date.now()
): AgentSessionFailureFact | undefined {
  if (!QUOTA_CODE.test(error) && !(piHttpErrorStatus(error) === 429 && QUOTA_SIGNAL.test(error))) {
    return undefined
  }
  const resetsAt = resetAtFromText(error, now)
  return agentSessionFailureFact('usageLimitReached', {
    detail: providerDiagnostic(error, 'person'),
    ...(resetsAt === undefined ? {} : { usageLimit: { resetsAt } })
  })
}
