import type {
  ProviderApiSpend,
  ProviderRateLimits
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { formatLocalDay } from '../../usage/reporting/range-query/usage-calendar-range'
import { readApiSpend } from './api-spend'

/** Pi has no plan windows; its slot only carries today's local spend from Pi's session logs. */
export function piApiKeyReading(now: number = Date.now()): ProviderRateLimits {
  return {
    provider: 'pi',
    session: null,
    weekly: null,
    updatedAt: now,
    error: null,
    status: 'idle',
    usageMetadata: { apiKeyBilling: true }
  }
}

// Spend needs no fetch of its own, so a state read refreshes it at most once a minute.
const SPEND_TTL_MS = 60_000
// A cold usage scan must not hold a status read; the next publication picks up its answer.
const SPEND_WAIT_MS = 3_000

type SpendRead = ProviderApiSpend | null | undefined

let cachedSpend: { at: number; spend: SpendRead } | null = null
let pendingSpend: Promise<SpendRead> | null = null

function refreshSpend(): Promise<SpendRead> {
  pendingSpend ??= readApiSpend('pi')
    .catch(() => undefined)
    .then((spend) => {
      cachedSpend = { at: Date.now(), spend }
      pendingSpend = null
      return spend
    })
  return pendingSpend
}

/** null hides the row while tracking is off; unknown keeps the last answer. */
export async function withPiApiSpend(
  reading: ProviderRateLimits | null,
  now: number = Date.now()
): Promise<ProviderRateLimits | null> {
  if (!reading) {
    return null
  }
  if (!cachedSpend || now - cachedSpend.at >= SPEND_TTL_MS) {
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      refreshSpend(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, SPEND_WAIT_MS)
        timer.unref?.()
      })
    ])
    clearTimeout(timer)
  }
  const spend = cachedSpend?.spend === undefined ? reading.apiSpend : cachedSpend?.spend
  const today = formatLocalDay(new Date(now))
  return { ...reading, apiSpend: spend && spend.day === today ? spend : null }
}
