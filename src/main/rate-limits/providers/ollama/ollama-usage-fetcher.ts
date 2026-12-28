import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'
import { cancelUnreadResponseBody } from '../../../lib/unread-response-body'
import type {
  ExtraUsageBalance,
  ProviderRateLimits,
  RateLimitWindow,
  OllamaUsageTotals
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { NetworkProxySettings } from '#shared/network/network-proxy'
import { OLLAMA_CLOUD_BASE_URL } from '#shared/ollama-cloud'
import { getMainHttpClient } from '../../../network/http-client'

/** Ollama cloud usage API: https://docs.ollama.com/api/balance.md, https://docs.ollama.com/api/cloud-usage.md */
const BALANCE_URL = `${OLLAMA_CLOUD_BASE_URL}/api/balance`
const USAGE_URL_30D = `${OLLAMA_CLOUD_BASE_URL}/api/usage?range=30d`
const API_TIMEOUT_MS = 15_000
export const OLLAMA_PROVIDER_ID = 'ollama' as const

const LegacyLimitSchema = lazyZodSchema(() =>
  z.object({
    remaining_percent: z.number().min(0).max(100),
    resets_at: z.string()
  })
)

const UsageResponseSchema = lazyZodSchema(() =>
  z.object({
    totals: z.object({
      request_count: z.number(),
      usage_usd: z.number().nullish(),
      input_tokens: z.number().nullish(),
      cached_input_tokens: z.number().nullish(),
      output_tokens: z.number().nullish()
    })
  })
)

// Both documented variants require `purchased`; legacy plans differ in the included limits.
const BalanceResponseSchema = lazyZodSchema(() =>
  z.union([
    z.object({
      included: z.object({
        balance_usd: z.number(),
        allowance_usd: z.number(),
        period: z.object({ from: z.string(), until: z.string() })
      }),
      purchased: z.object({ balance_usd: z.number() })
    }),
    z.object({
      included: z.object({
        session: LegacyLimitSchema,
        weekly: LegacyLimitSchema
      }),
      purchased: z.object({ balance_usd: z.number() })
    })
  ])
)

function parseDateMs(value: string): number | null {
  const time = Date.parse(value)
  return Number.isNaN(time) ? null : time
}

function usageTotalsFromParsed(
  totals: z.infer<typeof UsageResponseSchema>['totals']
): OllamaUsageTotals {
  return {
    spentUsd: totals.usage_usd ?? null,
    requestCount: totals.request_count,
    inputTokens: totals.input_tokens ?? null,
    cachedInputTokens: totals.cached_input_tokens ?? null,
    outputTokens: totals.output_tokens ?? null,
    purchasedBalanceUsd: null
  }
}

export type OllamaBalanceWindows = {
  session: RateLimitWindow | null
  weekly: RateLimitWindow | null
  /** Included allowance balance (modern plans); the status-bar currency meter. */
  extraUsage: ExtraUsageBalance | null
  /** Separately purchased credits, kept distinct from the included allowance (both plans). */
  purchasedBalanceUsd: number | null
}

/** Modern plans spend down a USD allowance; legacy plans expose session/weekly percents. */
export function parseOllamaBalanceResponse(payload: unknown): OllamaBalanceWindows {
  const parsed = BalanceResponseSchema.safeParse(payload)
  if (!parsed.success) {
    return { session: null, weekly: null, extraUsage: null, purchasedBalanceUsd: null }
  }
  const { included, purchased } = parsed.data
  const purchasedBalanceUsd = purchased.balance_usd
  if ('balance_usd' in included) {
    const spent = included.allowance_usd - included.balance_usd
    return {
      session: null,
      weekly: null,
      purchasedBalanceUsd,
      extraUsage: {
        unit: 'currency',
        balance: included.balance_usd,
        currencyCode: 'USD',
        spent,
        spendLimit: included.allowance_usd,
        spentPercent:
          included.allowance_usd > 0
            ? Math.round((spent / included.allowance_usd) * 10000) / 100
            : null,
        enabled: true,
        disabledReason: null,
        resetsAt: parseDateMs(included.period.until)
      }
    }
  }
  const sessionResetsAt = parseDateMs(included.session.resets_at)
  const weeklyResetsAt = parseDateMs(included.weekly.resets_at)
  return {
    session: {
      usedPercent: 100 - included.session.remaining_percent,
      windowMinutes: 300,
      resetsAt: sessionResetsAt,
      resetDescription: null
    },
    weekly: {
      usedPercent: 100 - included.weekly.remaining_percent,
      windowMinutes: 10080,
      resetsAt: weeklyResetsAt,
      resetDescription: null
    },
    purchasedBalanceUsd,
    extraUsage: {
      unit: 'currency',
      balance: null,
      currencyCode: 'USD',
      spent: null,
      spendLimit: null,
      spentPercent: null,
      enabled: true,
      disabledReason: null,
      resetsAt: null
    }
  }
}

function failed(
  error: string,
  failureKind: 'network' | 'server' | 'parse',
  updatedAt: number
): ProviderRateLimitsShape {
  return {
    provider: OLLAMA_PROVIDER_ID,
    session: null,
    weekly: null,
    updatedAt,
    error,
    status: 'error',
    usageMetadata: { source: 'web', failureKind }
  }
}

export function ollamaCloudMissingCredentials(): ProviderRateLimitsShape {
  return {
    provider: OLLAMA_PROVIDER_ID,
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    error: 'Ollama cloud credentials are not configured',
    status: 'unavailable',
    usageMetadata: { source: 'web', failureKind: 'missing-credentials' }
  }
}

type ProviderRateLimitsShape = ProviderRateLimits

/** 30d usage totals are Ollama-specific data; no fake monthly window, no invented quota percent. */
export async function fetchOllamaCloudRateLimits(options: {
  apiKey: string
  signal?: AbortSignal
  networkProxySettings?: NetworkProxySettings
}): Promise<ProviderRateLimitsShape> {
  const updatedAt = Date.now()
  const headers = {
    Authorization: `Bearer ${options.apiKey}`,
    'Content-Type': 'application/json'
  }
  const timeoutSignal = abortSignalWithTimeout(options.signal, API_TIMEOUT_MS)
  const requestController = new AbortController()
  const requestSignal = AbortSignal.any([timeoutSignal, requestController.signal])
  try {
    const client = getMainHttpClient()
    const requestInit = {
      method: 'GET',
      redirect: 'error' as const,
      headers,
      signal: requestSignal
    }
    const request = (url: string): Promise<Response> =>
      Promise.resolve().then(() => {
        if (options.networkProxySettings?.httpProxyUrl) {
          if (!client.fetchThroughProxy) {
            throw new Error(
              'Ollama configures a proxy that this host cannot enforce for usage checks.'
            )
          }
          return client.fetchThroughProxy(options.networkProxySettings, url, requestInit)
        }
        return client.fetch(url, requestInit)
      })

    const abortSiblingOnFailure = (url: string): Promise<Response> =>
      request(url).catch((error: unknown) => {
        requestController.abort()
        throw error
      })
    const [balanceResult, usageResult] = await Promise.allSettled([
      abortSiblingOnFailure(BALANCE_URL),
      abortSiblingOnFailure(USAGE_URL_30D)
    ])
    if (balanceResult.status === 'rejected' || usageResult.status === 'rejected') {
      const responses = [
        ...(balanceResult.status === 'fulfilled' ? [balanceResult.value] : []),
        ...(usageResult.status === 'fulfilled' ? [usageResult.value] : [])
      ]
      await Promise.all(responses.map(cancelUnreadResponseBody))
      if (balanceResult.status === 'rejected') {
        throw balanceResult.reason
      }
      if (usageResult.status === 'rejected') {
        throw usageResult.reason
      }
      throw new Error('Ollama usage request failed')
    }
    const balanceResponse = balanceResult.value
    const usageResponse = usageResult.value
    if (!balanceResponse.ok || !usageResponse.ok) {
      await Promise.all([balanceResponse, usageResponse].map(cancelUnreadResponseBody))
      return failed(
        `Ollama usage request failed (${balanceResponse.status}/${usageResponse.status})`,
        'server',
        updatedAt
      )
    }
    const jsonResults = await Promise.allSettled([balanceResponse.json(), usageResponse.json()])
    if (jsonResults.some((result) => result.status === 'rejected')) {
      await Promise.all([balanceResponse, usageResponse].map(cancelUnreadResponseBody))
      const failure = jsonResults.find((result) => result.status === 'rejected')
      throw failure?.status === 'rejected'
        ? failure.reason
        : new Error('Could not read Ollama usage response')
    }
    const [balancePayload, usagePayload] = jsonResults.map((result) =>
      result.status === 'fulfilled' ? result.value : undefined
    )
    const balance = parseOllamaBalanceResponse(balancePayload)
    const parsedUsage = UsageResponseSchema.safeParse(usagePayload)
    if (!parsedUsage.success) {
      return failed('Could not parse Ollama usage response', 'parse', updatedAt)
    }
    const usage = usageTotalsFromParsed(parsedUsage.data.totals)
    if (!balance.extraUsage && !balance.session && !balance.weekly) {
      return failed('Could not parse Ollama balance response', 'parse', updatedAt)
    }
    return {
      provider: OLLAMA_PROVIDER_ID,
      session: balance.session,
      weekly: balance.weekly,
      extraUsage: balance.extraUsage,
      // 30d spend is totals data, not a quota window; renderer reads ollamaUsageTotals.
      ollamaUsageTotals: { ...usage, purchasedBalanceUsd: balance.purchasedBalanceUsd },
      updatedAt,
      error: null,
      status: 'ok',
      usageMetadata: { source: 'web' }
    }
  } catch (error) {
    return failed(
      error instanceof Error ? error.message : 'Ollama usage request failed',
      'network',
      updatedAt
    )
  }
}
