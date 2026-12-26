import { createHash } from 'node:crypto'
import { z } from 'zod'
import type {
  PrepaidAccountBalance,
  ProviderRateLimits,
  UsageRateLimitFailureKind
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { readFetchResponseJsonWithinLimit } from '#shared/network/fetch-response-body'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { getMainHttpClient } from '../../../network/http-client'
import { parseUsageRetryAfterMs } from '../usage-retry-after'

export const BF16_ACCOUNT_URL = 'https://api.bf16.ai/v1/me'
const BF16_REQUEST_TIMEOUT_MS = 15_000
const BF16_MAX_RESPONSE_BYTES = 32_768

const Bf16AccountResponseSchema = lazyZodSchema(() =>
  z.object({
    object: z.literal('account'),
    balance: z.object({
      available_usd: z.number().finite().nonnegative(),
      reserved_usd: z.number().finite().nonnegative().optional()
    }),
    tier: z
      .object({
        id: z.string().trim().min(1).max(64).optional(),
        name: z.string().trim().min(1).max(64).optional(),
        max_concurrent_requests: z.number().int().nonnegative().optional(),
        max_input_tokens: z.number().int().nonnegative().optional(),
        requests_per_minute: z.number().int().nonnegative().optional()
      })
      .nullish(),
    concurrency: z
      .object({
        limit: z.number().int().positive(),
        in_use: z.number().int().nonnegative()
      })
      .nullish()
  })
)

export type ParsedBf16Account = {
  prepaidBalance: PrepaidAccountBalance
  planType: string | null
}

/** Bind readings to a non-secret digest of the active key so stale policy never carries balances across keys. */
export function bf16AuthProvenance(
  apiKey: string | null,
  credentialSource: 'saved' | 'env' | null
): string {
  const trimmed = apiKey?.trim()
  if (!trimmed) {
    return 'unverified'
  }
  const digest = createHash('sha256').update(trimmed).digest('hex').slice(0, 16)
  return `${credentialSource ?? 'saved'}:${digest}`
}

/** Parse bf16.ai `GET /v1/me` JSON into a normalized USD prepaid balance and optional tier label. */
export function parseBf16AccountPayload(payload: unknown): ParsedBf16Account | null {
  const parsed = Bf16AccountResponseSchema.safeParse(payload)
  if (!parsed.success) {
    return null
  }
  const availableUsd = parsed.data.balance.available_usd
  const reservedUsd = parsed.data.balance.reserved_usd ?? 0
  const concurrency = parsed.data.concurrency
    ? { inUse: parsed.data.concurrency.in_use, limit: parsed.data.concurrency.limit }
    : undefined
  const planType = parsed.data.tier?.name ?? parsed.data.tier?.id ?? null

  return {
    prepaidBalance: {
      available: availableUsd > 0,
      entries: [
        {
          currencyCode: 'USD',
          total: availableUsd,
          granted: 0,
          toppedUp: availableUsd,
          reserved: reservedUsd
        }
      ],
      ...(concurrency ? { concurrency } : {})
    },
    planType
  }
}

export function bf16BalanceFailure(
  error: string | null,
  failureKind: UsageRateLimitFailureKind,
  status: 'error' | 'unavailable' = 'error',
  extra?: { retryAtMs?: number; credentialSource?: string; authProvenance?: string }
): ProviderRateLimits {
  return {
    provider: 'bf16',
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
      ...(extra?.credentialSource ? { credentialSource: extra.credentialSource } : {}),
      ...(extra?.authProvenance ? { authProvenance: extra.authProvenance } : {})
    }
  }
}

export async function fetchBf16Usage(
  apiKey: string | null,
  credentialSource: 'saved' | 'env' | null,
  signal?: AbortSignal
): Promise<ProviderRateLimits> {
  const trimmedKey = apiKey?.trim() ?? ''
  if (!trimmedKey) {
    return bf16BalanceFailure(null, 'missing-credentials', 'unavailable', {
      authProvenance: 'unverified'
    })
  }
  const meta = {
    credentialSource: credentialSource === 'env' ? 'env' : 'api-key',
    authProvenance: bf16AuthProvenance(trimmedKey, credentialSource)
  }
  if (signal?.aborted) {
    return bf16BalanceFailure(
      'bf16.ai balance refresh was cancelled',
      'usage-unavailable',
      'error',
      meta
    )
  }
  const timeout = AbortSignal.timeout(BF16_REQUEST_TIMEOUT_MS)
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
  let response: Response
  try {
    response = await getMainHttpClient().fetch(BF16_ACCOUNT_URL, {
      method: 'GET',
      headers: { Authorization: `Bearer ${trimmedKey}`, Accept: 'application/json' },
      redirect: 'error',
      credentials: 'omit',
      signal: requestSignal
    })
  } catch {
    if (signal?.aborted) {
      return bf16BalanceFailure(
        'bf16.ai balance refresh was cancelled',
        'usage-unavailable',
        'error',
        meta
      )
    }
    return bf16BalanceFailure(
      timeout.aborted ? 'bf16.ai balance request timed out' : 'bf16.ai balance request failed',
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
      return bf16BalanceFailure('bf16.ai rejected the API key', 'stale-token', 'error', meta)
    }
    if (response.status === 429) {
      return bf16BalanceFailure(
        'bf16.ai balance request was rate-limited',
        'rate-limited',
        'error',
        {
          ...meta,
          ...(retryAfterMs ? { retryAtMs: Date.now() + retryAfterMs } : {})
        }
      )
    }
    return bf16BalanceFailure(
      `bf16.ai balance service returned HTTP ${response.status}`,
      'server',
      'error',
      meta
    )
  }
  try {
    const raw = await readFetchResponseJsonWithinLimit<unknown>(response, BF16_MAX_RESPONSE_BYTES)
    if (signal?.aborted) {
      return bf16BalanceFailure(
        'bf16.ai balance refresh was cancelled',
        'usage-unavailable',
        'error',
        meta
      )
    }
    const parsed = parseBf16AccountPayload(raw)
    if (!parsed) {
      return bf16BalanceFailure(
        'bf16.ai returned an invalid balance payload',
        'parse',
        'error',
        meta
      )
    }
    return {
      provider: 'bf16',
      session: null,
      weekly: null,
      monthly: null,
      prepaidBalance: parsed.prepaidBalance,
      planType: parsed.planType,
      updatedAt: Date.now(),
      error: null,
      status: 'ok',
      usageMetadata: {
        source: 'web',
        lastSuccessfulSource: 'web',
        credentialSource: meta.credentialSource,
        authProvenance: meta.authProvenance
      }
    }
  } catch {
    if (signal?.aborted) {
      return bf16BalanceFailure(
        'bf16.ai balance refresh was cancelled',
        'usage-unavailable',
        'error',
        meta
      )
    }
    return bf16BalanceFailure(
      timeout.aborted
        ? 'bf16.ai balance request timed out'
        : 'bf16.ai returned an invalid balance payload',
      timeout.aborted ? 'network' : 'parse',
      'error',
      meta
    )
  }
}
