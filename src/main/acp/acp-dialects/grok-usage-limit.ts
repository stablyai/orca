import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { usageLimitResetsAt } from '../../../shared/agent-session/failures/agent-session-usage-limit'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'
import { providerResetWaitMs } from './provider-reset-wait'
import { providerUsageLimitEnding } from './provider-usage-limit-ending'

// Grok reports an exhausted subscription as an internal error. Other 402s can require payment.
const BALANCE = /^(?:Grok Build )?usage balance exhausted\b/i
const STATUS =
  /^(?:API error \(status 402(?: Payment Required)?\)|Request failed \(402\)|(?:HTTP |status )?402(?: Payment Required)?)\s*[:/-]\s*/i

export function grokBalanceFailure(words: string, at: number, status?: unknown) {
  if (status !== undefined && status !== 402) {
    return undefined
  }
  const text = words.trim()
  const message = text.replace(STATUS, '')
  if (
    !BALANCE.test(message) ||
    (status !== 402 && message === text && !/^Grok Build /i.test(message))
  ) {
    return undefined
  }
  const wait = providerResetWaitMs(message)
  const resetsAt = wait === undefined ? undefined : usageLimitResetsAt(Math.ceil(at + wait), at)
  // An empty limit is a confirmed balance stop with no reset, distinct from Grok's bare 429.
  return { stopReason: 'rate_limit', usageLimit: resetsAt === undefined ? {} : { resetsAt } }
}

const billingSchema = lazyZodSchema(() =>
  z.object({
    config: z.object({
      creditUsagePercent: z.literal(100),
      currentPeriod: z.object({
        type: z.enum(['USAGE_PERIOD_TYPE_WEEKLY', 'USAGE_PERIOD_TYPE_MONTHLY']),
        start: z.iso.datetime({ offset: true }),
        end: z.iso.datetime({ offset: true })
      })
    })
  })
)

// Ask the failing process: the host's usage widget can belong to a different Grok login.
export async function grokUsageLimitReset(
  connection: Pick<AcpStructuredConnection, 'requestExtension'>,
  at: number
) {
  const reply = await connection.requestExtension('_x.ai/billing', {}, 2_000)
  const period = billingSchema.safeParse(reply).data?.config.currentPeriod
  if (!period || Date.parse(period.start) > at) {
    return undefined
  }
  const resetsAt = usageLimitResetsAt(Date.parse(period.end), at)
  if (resetsAt === undefined || resetsAt <= at) {
    return undefined
  }
  return providerUsageLimitEnding(period.type === 'USAGE_PERIOD_TYPE_WEEKLY', resetsAt).usageLimit
}
