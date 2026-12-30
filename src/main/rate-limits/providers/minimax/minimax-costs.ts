import type { PrepaidAccountBalance } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { readFetchResponseJsonWithinLimit } from '#shared/network/fetch-response-body'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'
import { parseUsageNumber } from '../usage-number'
import { fetchMiniMaxWithApiKey, MINIMAX_API_KEY_TIMEOUT_MS } from './minimax-request-context'

type MiniMaxCostItem = {
  amount: { actual_amount: unknown; currency: unknown }
  quantity: unknown
  quantity_unit: unknown
}

type MiniMaxCostsPayload = {
  data: { results: MiniMaxCostItem[] }[]
  has_more: boolean
}

export async function fetchMiniMaxCosts(
  origin: string,
  apiKey: string,
  currencyCode: string,
  parentSignal?: AbortSignal
): Promise<NonNullable<PrepaidAccountBalance['billing']> | null> {
  const daySeconds = 86_400
  const today = Math.floor(Date.now() / 1000 / daySeconds) * daySeconds
  const endpoint = new URL('/v1/admin/billing/costs', origin)
  endpoint.search = new URLSearchParams({
    start_time: String(today - 7 * daySeconds),
    end_time: String(today),
    bucket_width: '1d',
    group_by: 'fee_id',
    limit: '7'
  }).toString()

  try {
    const { response } = await fetchMiniMaxWithApiKey({
      apiKey,
      endpoint: endpoint.href,
      redirect: 'error',
      signal: abortSignalWithTimeout(parentSignal, MINIMAX_API_KEY_TIMEOUT_MS)
    })
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      return null
    }

    const payload = await readFetchResponseJsonWithinLimit<MiniMaxCostsPayload>(response, 524_288)
    if (payload.has_more !== false || !Array.isArray(payload.data)) {
      return null
    }
    let spent = 0
    let tokens = 0
    for (const bucket of payload.data) {
      if (!Array.isArray(bucket.results)) {
        return null
      }
      for (const item of bucket.results) {
        const cost = parseUsageNumber(item.amount?.actual_amount)
        const count = item.quantity_unit === 'token' ? parseUsageNumber(item.quantity) : 0
        if (cost === null || item.amount.currency !== currencyCode || count === null) {
          return null
        }
        spent += cost
        tokens += count
      }
    }
    return Number.isFinite(spent) && Number.isSafeInteger(tokens)
      ? { currencyCode, spent, tokens }
      : null
  } catch {
    return null
  }
}
