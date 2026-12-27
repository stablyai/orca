import {
  agentSessionFailureFact,
  providerDiagnostic,
  type AgentSessionFailureFact
} from '../../../../shared/agent-session/failures/agent-session-failure'
import { usageLimitResetsAt } from '../../../../shared/agent-session/failures/agent-session-usage-limit'
import { isProviderBillingRefusal } from '../../../acp/acp-dialects/provider-billing-refusal'
import { providerResetWaitMs } from '../../../acp/acp-dialects/provider-reset-wait'

const QUOTA_CODE = /\bAccountQuotaExceeded\b/i
const STATUSLESS_USAGE_LIMIT = /^You have hit your ChatGPT usage limit\b/i
const QUOTA_SIGNAL =
  /\b(?:usage[ _-]limit(?:[ _-](?:reached|exceeded)| has been (?:reached|exceeded))|(?:reached|exceeded|hit) (?:your |the )?(?:current |daily |weekly |monthly |hourly |session |\d+[- ]?(?:hour|day|week|month) )?(?:quota|usage limit)|quota(?:[ _-](?:exceeded|reached|exhausted)| has been (?:exceeded|reached|exhausted))|usage quota)\b/i
const RESET_AT =
  /\b(?:resets?|retry|try again)[ \t]+(?:at|after)[ \t]+(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(?:[ \t]*(Z|([+-])(\d{2}):?(\d{2}))|[ \t]+(UTC|GMT))(?![A-Za-z0-9:+-])/gi

function fractionalMilliseconds(fraction: string | undefined): number {
  if (fraction === undefined) {
    return 0
  }
  const wholeMs = Number(fraction.slice(0, 3).padEnd(3, '0'))
  // Round sub-millisecond fractions up so auto-continue never fires before the reset instant.
  return /[1-9]/.test(fraction.slice(3)) ? wholeMs + 1 : wholeMs
}

function absoluteResetAtFromMatch(match: RegExpExecArray, now: number): number | undefined {
  const [
    ,
    yearText,
    monthText,
    dayText,
    hourText,
    minuteText,
    secondText,
    fractionText,
    ,
    sign,
    offH,
    offM
  ] = match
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
  if (sign !== undefined) {
    const hours = Number(offH)
    const minutes = Number(offM)
    if (hours > 23 || minutes > 59) {
      return undefined
    }
    offsetMs = (sign === '-' ? -1 : 1) * (hours * 60 + minutes) * 60_000
  }
  // A timestamp that drops seconds can reset up to 59s after :00; round to the minute's end.
  const subMinuteMs = secondText === undefined ? 60_000 : fractionalMilliseconds(fractionText)
  const resetsAt = wall + subMinuteMs - offsetMs
  return resetsAt > now ? usageLimitResetsAt(resetsAt, now) : undefined
}

function absoluteResetAtFromText(error: string, now: number): number | undefined {
  for (const match of error.matchAll(RESET_AT)) {
    const resetsAt = absoluteResetAtFromMatch(match, now)
    if (resetsAt !== undefined) {
      return resetsAt
    }
  }
  return undefined
}

function resetAtFromText(
  error: string,
  now: number,
  relativeFrom: number | null = now
): number | undefined {
  const absolute = absoluteResetAtFromText(error, now)
  if (absolute !== undefined) {
    return absolute
  }
  if (
    relativeFrom === null ||
    !Number.isFinite(relativeFrom) ||
    relativeFrom <= 0 ||
    relativeFrom > now
  ) {
    return undefined
  }
  const wait = providerResetWaitMs(error)
  if (wait === undefined) {
    return undefined
  }
  const resetsAt = Math.ceil(relativeFrom + wait)
  return resetsAt > now ? usageLimitResetsAt(resetsAt, now) : undefined
}

export function piUsageLimitFailure(
  error: string,
  status: number | undefined,
  now: number = Date.now(),
  relativeFrom: number | null = now
): AgentSessionFailureFact | undefined {
  if ((status !== undefined && status !== 429) || isProviderBillingRefusal(error)) {
    return undefined
  }
  if (
    !QUOTA_CODE.test(error) &&
    !STATUSLESS_USAGE_LIMIT.test(error.trimStart()) &&
    !(status === 429 && QUOTA_SIGNAL.test(error))
  ) {
    return undefined
  }
  const resetsAt = resetAtFromText(error, now, relativeFrom)
  return agentSessionFailureFact('usageLimitReached', {
    detail: providerDiagnostic(error, 'person'),
    ...(resetsAt === undefined ? {} : { usageLimit: { resetsAt } })
  })
}
