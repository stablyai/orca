import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import type {
  PrepaidAccountBalance,
  PrepaidBalanceEntry,
  ProviderRateLimits,
  UsageRateLimitFailureKind
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { readFetchResponseJsonWithinLimit } from '../../../../shared/network/fetch-response-body'
import { getMainHttpClient } from '../../../network/http-client'
import { parseUsageRetryAfterMs } from '../usage-retry-after'

export const DEEPSEEK_BALANCE_URL = 'https://api.deepseek.com/user/balance'
const DEEPSEEK_REQUEST_TIMEOUT_MS = 15_000
const DEEPSEEK_MAX_RESPONSE_BYTES = 32_768

const NumericText = lazyZodSchema(() =>
  z
    .string()
    .max(64)
    .regex(/^-?\d+(?:\.\d+)?$/)
)

const DeepSeekBalanceRowSchema = lazyZodSchema(() =>
  z.object({
    currency: z
      .string()
      .trim()
      .regex(/^[A-Za-z]{3}$/),
    total_balance: NumericText,
    granted_balance: NumericText,
    topped_up_balance: NumericText
  })
)

const DeepSeekBalanceResponseSchema = lazyZodSchema(() =>
  z.object({
    is_available: z.boolean(),
    balance_infos: z.array(DeepSeekBalanceRowSchema).max(8)
  })
)

/** Parse DeepSeek `/user/balance` JSON into normalized prepaid balance entries, deduplicated by currency. */
export function parseDeepSeekBalancePayload(payload: unknown): PrepaidAccountBalance | null {
  const parsed = DeepSeekBalanceResponseSchema.safeParse(payload)
  if (!parsed.success) {
    return null
  }
  const seen = new Set<string>()
  const entries: PrepaidBalanceEntry[] = []
  for (const row of parsed.data.balance_infos) {
    const currencyCode = row.currency.toUpperCase()
    if (seen.has(currencyCode)) {
      return null
    }
    const total = Number(row.total_balance)
    const granted = Number(row.granted_balance)
    const toppedUp = Number(row.topped_up_balance)
    if (!Number.isFinite(total) || !Number.isFinite(granted) || !Number.isFinite(toppedUp)) {
      return null
    }
    seen.add(currencyCode)
    entries.push({ currencyCode, total, granted, toppedUp })
  }
  if (parsed.data.is_available && entries.length === 0) {
    return null
  }
  // Prefer USD/CNY ordering deterministically so multi-currency chips do not flicker between refreshes.
  const order = (code: string) => (code === 'USD' ? 0 : code === 'CNY' ? 1 : 2)
  entries.sort(
    (a, b) =>
      order(a.currencyCode) - order(b.currencyCode) || a.currencyCode.localeCompare(b.currencyCode)
  )
  return { available: parsed.data.is_available, entries }
}

export function deepSeekBalanceFailure(
  error: string | null,
  failureKind: UsageRateLimitFailureKind,
  status: 'error' | 'unavailable' = 'error',
  extra?: { retryAtMs?: number; credentialSource?: string }
): ProviderRateLimits {
  return {
    provider: 'deepseek',
    session: null,
    weekly: null,
    monthly: null,
    prepaidBalance: null,
    updatedAt: Date.now(),
    error,
    status,
    usageMetadata: {
      source: 'web',
      failureKind,
      ...(extra?.retryAtMs ? { retryAtMs: extra.retryAtMs } : {}),
      ...(extra?.credentialSource ? { credentialSource: extra.credentialSource } : {})
    }
  }
}

export async function fetchDeepSeekUsage(
  apiKey: string | null,
  credentialSource: 'saved' | 'env' | null,
  signal?: AbortSignal
): Promise<ProviderRateLimits> {
  if (!apiKey) {
    return deepSeekBalanceFailure(null, 'missing-credentials', 'unavailable')
  }
  const meta = { credentialSource: credentialSource === 'env' ? 'env' : 'api-key' }
  const timeout = AbortSignal.timeout(DEEPSEEK_REQUEST_TIMEOUT_MS)
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
  let response: Response
  try {
    response = await getMainHttpClient().fetch(DEEPSEEK_BALANCE_URL, {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
      redirect: 'error',
      credentials: 'omit',
      signal: requestSignal
    })
  } catch {
    return deepSeekBalanceFailure(
      timeout.aborted ? 'DeepSeek balance request timed out' : 'DeepSeek balance request failed',
      'network',
      'error',
      meta
    )
  }
  if (!response.ok) {
    const retryAfterMs =
      response.status === 429 ? parseUsageRetryAfterMs(response.headers.get('retry-after')) : null
    await response.body?.cancel().catch(() => undefined)
    if (response.status === 401 || response.status === 403) {
      return deepSeekBalanceFailure('DeepSeek rejected the API key', 'stale-token', 'error', meta)
    }
    if (response.status === 429) {
      return deepSeekBalanceFailure(
        'DeepSeek balance request was rate-limited',
        'rate-limited',
        'error',
        {
          ...meta,
          ...(retryAfterMs ? { retryAtMs: Date.now() + retryAfterMs } : {})
        }
      )
    }
    return deepSeekBalanceFailure(
      `DeepSeek balance service returned HTTP ${response.status}`,
      'server',
      'error',
      meta
    )
  }
  try {
    const raw = await readFetchResponseJsonWithinLimit<unknown>(
      response,
      DEEPSEEK_MAX_RESPONSE_BYTES
    )
    const prepaidBalance = parseDeepSeekBalancePayload(raw)
    if (!prepaidBalance) {
      return deepSeekBalanceFailure(
        'DeepSeek returned an invalid balance payload',
        'parse',
        'error',
        meta
      )
    }
    return {
      provider: 'deepseek',
      session: null,
      weekly: null,
      monthly: null,
      prepaidBalance,
      updatedAt: Date.now(),
      error: null,
      status: 'ok',
      usageMetadata: {
        source: 'web',
        lastSuccessfulSource: 'web',
        credentialSource: meta.credentialSource
      }
    }
  } catch {
    return deepSeekBalanceFailure(
      requestSignal.aborted
        ? 'DeepSeek balance request timed out'
        : 'DeepSeek returned an invalid balance payload',
      requestSignal.aborted ? 'network' : 'parse',
      'error',
      meta
    )
  }
}
