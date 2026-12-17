import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { z } from 'zod'
import type { KimiBalance } from '../../shared/agent-usage/kimi-api'
import { readFetchResponseJsonWithinLimit } from '../../shared/network/fetch-response-body'
import type { MainHttpClient } from '../network/http-client'
import { parseUsageRetryAfterMs } from '../rate-limits/providers/usage-retry-after'

const responseSchema = lazyZodSchema(() =>
  z.object({
    code: z.literal(0),
    status: z.literal(true),
    data: z.object({
      available_balance: z.number().finite().nonnegative(),
      cash_balance: z.number().finite(),
      voucher_balance: z.number().finite().nonnegative()
    })
  })
)

/** Preserve the server's available amount. Negative cash cannot offset vouchers. */
export function parseBalance(payload: unknown): KimiBalance['entry'] {
  const result = responseSchema.safeParse(payload)
  if (!result.success) {
    return null
  }
  const {
    available_balance: total,
    cash_balance: toppedUp,
    voucher_balance: granted
  } = result.data.data
  if (toppedUp < 0 && Math.abs(total - granted) > Number.EPSILON * Math.max(1, total, granted)) {
    return null
  }
  return { currencyCode: 'CNY', total, toppedUp, granted }
}

export async function requestBalance(
  client: MainHttpClient,
  key: string,
  signal: AbortSignal
): Promise<Pick<KimiBalance, 'error' | 'entry' | 'retryAt'>> {
  const failure = (error: KimiBalance['error'], retryAt: number | null = null) => ({
    error,
    entry: null,
    retryAt
  })
  try {
    const response = await client.fetch('https://api.moonshot.cn/v1/users/me/balance', {
      method: 'GET',
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      signal
    })
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined)
      if (response.status === 401) {
        return failure('unauthorized')
      }
      if (response.status === 403) {
        return failure('forbidden')
      }
      if (response.status === 429) {
        return failure(
          'limited',
          Date.now() + (parseUsageRetryAfterMs(response.headers.get('retry-after')) ?? 60_000)
        )
      }
      return failure('service')
    }
    try {
      const entry = parseBalance(await readFetchResponseJsonWithinLimit<unknown>(response, 32_768))
      return entry ? { entry, error: null, retryAt: null } : failure('invalid')
    } catch {
      return failure(signal.aborted ? 'network' : 'invalid')
    }
  } catch {
    return failure('network')
  }
}
