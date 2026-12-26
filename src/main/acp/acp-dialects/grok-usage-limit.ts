import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { usageLimitResetsAt } from '#shared/agent-session/failures/agent-session-usage-limit'

// Grok reports a spent subscription in one of two 402 wrappers, or bare with http_status 402.
const BALANCE_SENTENCE = /^(?:Grok Build )?usage balance exhausted\b/i
const WRAPPED_BALANCE =
  /^(?:Request failed \(402\)|API error \(status 402 Payment Required\))(?::\s*|\s+)(?:Grok Build )?usage balance exhausted\b/i

export function isGrokBalanceExhausted(words: string | null | undefined, data?: unknown): boolean {
  const status = data && typeof data === 'object' && 'http_status' in data ? data.http_status : null
  if (status != null && status !== 402) {
    return false
  }
  const text = words?.slice(0, 512) ?? ''
  return WRAPPED_BALANCE.test(text) || (status === 402 && BALANCE_SENTENCE.test(text))
}

const billingSchema = lazyZodSchema(() =>
  z.looseObject({ creditUsagePercent: z.number().finite() })
)
const periodSchema = lazyZodSchema(() =>
  z.looseObject({
    type: z.enum(['USAGE_PERIOD_TYPE_WEEKLY', 'USAGE_PERIOD_TYPE_MONTHLY']).nullish(),
    end: z.iso.datetime({ offset: true })
  })
)

/** The reset a full allowance's own period names, or why the reply proves none. */
export function grokBillingReset(reply: unknown, now: number) {
  const cfg = reply && typeof reply === 'object' && 'config' in reply ? reply.config : undefined
  const parsed = billingSchema.safeParse(cfg ?? reply).data
  if (!parsed || parsed.creditUsagePercent < 100) {
    return parsed ? 'not_full' : 'billing_failed'
  }
  const period = periodSchema.safeParse(parsed.currentPeriod).data
  const resetsAt = period && usageLimitResetsAt(Date.parse(period.end), now)
  if (!resetsAt || resetsAt <= now) {
    return 'no_period'
  }
  const win = period.type === 'USAGE_PERIOD_TYPE_WEEKLY' ? { window: 'weekly' as const } : {}
  return { ...win, resetsAt }
}
