import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  usageLimitResetsAt,
  type AgentSessionUsageLimit
} from '#shared/agent-session/failures/agent-session-usage-limit'

// Grok reports a spent subscription as an internal error; its other 402s ask for a payment.
const BALANCE_EXHAUSTED = /\b402\b[^\n]{0,40}\busage balance exhausted\b/i

export const isGrokBalanceExhausted = (words: string | null | undefined): boolean =>
  BALANCE_EXHAUSTED.test(words?.slice(0, 512) ?? '')

const billingSchema = lazyZodSchema(() =>
  z.looseObject({
    creditUsagePercent: z.number().finite(),
    currentPeriod: z.looseObject({ type: z.string().optional(), end: z.string() }).optional()
  })
)

/** The reset a full allowance's own period names, or why the reply proves none. */
export function grokBillingReset(
  reply: unknown,
  now: number
): AgentSessionUsageLimit | 'billing_failed' | 'not_full' | 'no_period' {
  const cfg = reply && typeof reply === 'object' && 'config' in reply ? reply.config : undefined
  const parsed = billingSchema.safeParse(cfg ?? reply).data
  if (!parsed || parsed.creditUsagePercent < 100) {
    return parsed ? 'not_full' : 'billing_failed'
  }
  const period = parsed.currentPeriod
  const resetsAt = period && usageLimitResetsAt(Date.parse(period.end), now)
  return resetsAt && resetsAt > now
    ? { ...(period.type === 'USAGE_PERIOD_TYPE_WEEKLY' ? { window: 'weekly' } : {}), resetsAt }
    : 'no_period'
}
