import { usageLimitResetsAt } from '../../../shared/agent-session/failures/agent-session-usage-limit'
import type { AcpTurnEnding } from './acp-dialect'
import { providerResetWaitMs } from './provider-reset-wait'

const RATE_LIMIT_LEAD = /\bReached free model rate limit\b/
const EXHAUSTED_QUOTA = /\busage quota has been exhausted\b/
const ABSOLUTE_RESET = /\bat (\d{1,2}):(\d{2}) UTC\b/

function absoluteResetUtc(at: number, hour: number, minute: number): number | undefined {
  if (hour > 23 || minute > 59) {
    return undefined
  }
  const day = new Date(at)
  let reset = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), hour, minute)
  if (reset <= at) {
    reset += 24 * 60 * 60_000
  }
  return usageLimitResetsAt(reset, at)
}

export function devinRateLimitFailure(
  words: string,
  at: number
): Pick<AcpTurnEnding, 'stopReason' | 'usageLimit'> | undefined {
  if (!RATE_LIMIT_LEAD.test(words) && !EXHAUSTED_QUOTA.test(words)) {
    return undefined
  }
  const absolute = ABSOLUTE_RESET.exec(words)
  const wait = providerResetWaitMs(words)
  const resetsAt =
    (absolute ? absoluteResetUtc(at, Number(absolute[1]), Number(absolute[2])) : undefined) ??
    (wait === undefined ? undefined : usageLimitResetsAt(Math.round(at + wait), at))
  return {
    stopReason: 'rate_limit',
    ...(resetsAt === undefined ? {} : { usageLimit: { resetsAt } })
  }
}
