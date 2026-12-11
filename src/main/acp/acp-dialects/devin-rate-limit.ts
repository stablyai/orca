import {
  usageLimitResetsAt,
  type AgentSessionUsageLimit
} from '../../../shared/agent-session/failures/agent-session-usage-limit'
import type { AcpTurnEnding } from './acp-dialect'
import { providerResetWaitMs } from './provider-reset-wait'

const FREE_MODEL_RATE_LIMIT = /\bReached free model rate limit\b/i
const EXHAUSTED_QUOTA = /\busage quota has been exhausted\b/i
const WEEKLY_QUOTA = /\bweekly usage quota has been exhausted\b/i
const ABSOLUTE_RESET_UTC = /\bat (\d{1,2}):(\d{2}) UTC\b/i
const DAY_MS = 24 * 60 * 60_000

function absoluteResetUtc(at: number, hour: number, minute: number): number | undefined {
  if (hour > 23 || minute > 59) {
    return undefined
  }
  const day = new Date(at)
  // The text drops seconds; the end of its minute is never before the real reset or pushed a day out mid-minute.
  let reset =
    Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), hour, minute) + 60_000
  if (reset <= at) {
    reset += DAY_MS
  }
  return usageLimitResetsAt(reset, at)
}

/** Devin's prompt failure as a usage-limit ending; undefined for unrelated failures. */
export function devinRateLimitFailure(
  words: string,
  at: number
): Pick<AcpTurnEnding, 'stopReason' | 'usageLimit'> | undefined {
  if (!FREE_MODEL_RATE_LIMIT.test(words) && !EXHAUSTED_QUOTA.test(words)) {
    return undefined
  }
  // Prefer the relative wait: it shares the scheduler's local clock and stays exact on sub-minute resets.
  const wait = providerResetWaitMs(words)
  const relativeResetsAt =
    wait === undefined ? undefined : usageLimitResetsAt(Math.ceil(at + wait), at)
  const absolute = relativeResetsAt === undefined ? ABSOLUTE_RESET_UTC.exec(words) : null
  const resetsAt =
    relativeResetsAt ??
    (absolute ? absoluteResetUtc(at, Number(absolute[1]), Number(absolute[2])) : undefined)
  const usageLimit: AgentSessionUsageLimit = {
    ...(WEEKLY_QUOTA.test(words) ? { window: 'weekly' as const } : {}),
    ...(resetsAt === undefined ? {} : { resetsAt })
  }
  return {
    stopReason: 'rate_limit',
    ...(usageLimit.window !== undefined || usageLimit.resetsAt !== undefined ? { usageLimit } : {})
  }
}
