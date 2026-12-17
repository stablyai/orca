import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { z } from 'zod'
import {
  canPollKimi,
  type KimiBalance,
  type KimiRefreshArgs,
  type KimiRefreshResult
} from '../../shared/agent-usage/kimi-api'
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

export type PendingBalanceRequest = ReturnType<typeof startBalanceRequest> & {
  result: Promise<KimiRefreshResult>
  denied: boolean
  previousAttempt: number | null
}

export function startBalanceRequest(
  client: MainHttpClient,
  key: string,
  manual: KimiRefreshArgs[0]
) {
  const controller = new AbortController()
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)])
  let dispatched = false
  const response = requestBalance(client, key, signal, () => {
    // The proxy wait may finish after permission was revoked.
    signal.throwIfAborted()
    dispatched = true
  })
  function revokedBy(next: KimiBalance) {
    return !dispatched && (manual === 'shared' ? next.hidden : !manual && !canPollKimi(next))
  }
  return { controller, response, revokedBy }
}

async function requestBalance(
  client: MainHttpClient,
  key: string,
  signal: AbortSignal,
  beforeSend: () => void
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
      signal,
      beforeSend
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
