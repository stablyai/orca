import { createHash } from 'node:crypto'
import { z } from 'zod'
import type {
  ProviderRateLimits,
  UsageRateLimitFailureKind
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { readFetchResponseJsonWithinLimit } from '#shared/network/fetch-response-body'
import { getRateLimitHttpClient } from '../../rate-limit-http-client'
import { resolvePiAccountDir, readPiRadiusCredential, type RadiusAuthRead } from './radius-auth'
import {
  NO_RADIUS_BUDGET_WINDOWS,
  radiusBudgetWindowsFromUsage,
  type RadiusBudgetWindows
} from './radius-budgets'

const RADIUS_REQUEST_TIMEOUT_MS = 15_000
const RADIUS_MAX_RESPONSE_BYTES = 64 * 1024
const RADIUS_BALANCE_CACHE_TTL_MS = 60_000

const Amount = lazyZodSchema(() => z.number().finite())
const Currency = lazyZodSchema(() =>
  z
    .string()
    .trim()
    .min(1)
    .max(8)
)

const RadiusBalanceStateSchema = lazyZodSchema(() =>
  z.object({
    credit_balance: Amount,
    reserved: Amount,
    available: Amount,
    updated_at: z.string().max(64).nullish()
  })
)

const RadiusContextResponseSchema = lazyZodSchema(() =>
  z.object({
    organization: z.object({ id: z.string().trim().min(1).max(128) })
  })
)

const RadiusBalanceResponseSchema = lazyZodSchema(() =>
  z.object({
    currency: Currency,
    balance: RadiusBalanceStateSchema
  })
)

const RadiusSummaryResponseSchema = lazyZodSchema(() =>
  z.object({
    currency: Currency,
    balance: RadiusBalanceStateSchema.optional(),
    current_period: z
      .object({
        actual_charged: Amount
      })
      .nullish()
  })
)

const RadiusPlanOverflowResponseSchema = lazyZodSchema(() =>
  z.object({ plan_overflow_enabled: z.boolean() })
)

export type RadiusBalancePayload = {
  currency: string
  balance: {
    credit_balance: number
    reserved: number
    available: number
    updated_at?: string | null
  }
}
export type RadiusSummaryPayload = {
  currency: string
  current_period?: { actual_charged: number } | null
}

export function parseRadiusContextPayload(payload: unknown): string | null {
  const parsed = RadiusContextResponseSchema.safeParse(payload)
  return parsed.success ? parsed.data.organization.id : null
}

export function parseRadiusBalancePayload(payload: unknown): RadiusBalancePayload | null {
  const parsed = RadiusBalanceResponseSchema.safeParse(payload)
  return parsed.success ? parsed.data : null
}

export function parseRadiusSummaryPayload(payload: unknown): RadiusSummaryPayload | null {
  const parsed = RadiusSummaryResponseSchema.safeParse(payload)
  return parsed.success ? parsed.data : null
}

/** Reads the plan → pay-as-you-go overflow switch; an owner-only refusal leaves it unknown. */
export function parseRadiusPlanOverflowPayload(payload: unknown): boolean | null {
  const parsed = RadiusPlanOverflowResponseSchema.safeParse(payload)
  return parsed.success ? parsed.data.plan_overflow_enabled : null
}

type RadiusReadingExtras = {
  budgetWindows?: RadiusBudgetWindows
  /** Null when the switch was refused or unreadable, so the reading claims nothing about it. */
  planOverflow?: boolean | null
}

/** Balance becomes the prepaid chip; month-to-date actual charges become the spend line; budgets become windows. */
export function radiusReadingFromBilling(
  balance: RadiusBalancePayload,
  summary: RadiusSummaryPayload | null,
  now = Date.now(),
  extras: RadiusReadingExtras = {}
): ProviderRateLimits {
  const budgetWindows = extras.budgetWindows ?? NO_RADIUS_BUDGET_WINDOWS
  const currencyCode = balance.currency.toUpperCase()
  const total = balance.balance.credit_balance
  const spent =
    summary && summary.currency.toUpperCase() === currencyCode
      ? (summary.current_period?.actual_charged ?? null)
      : null
  return {
    provider: 'radius',
    session: null,
    weekly: null,
    monthly: budgetWindows.monthly,
    ...(budgetWindows.buckets.length > 0 ? { buckets: budgetWindows.buckets } : {}),
    extraUsage: {
      enabled: true,
      disabledReason: null,
      resetsAt: null,
      unit: 'currency',
      balance: null,
      currencyCode,
      spent,
      spendLimit: null,
      spentPercent: null
    },
    prepaidBalance: {
      available: balance.balance.available > 0,
      entries: [{ currencyCode, total, granted: 0, toppedUp: 0 }]
    },
    updatedAt: now,
    error: null,
    status: 'ok',
    usageMetadata: {
      source: 'web',
      lastSuccessfulSource: 'web',
      credentialSource: 'pi-auth',
      ...(typeof extras.planOverflow === 'boolean'
        ? { radiusPlanOverflow: extras.planOverflow }
        : {})
    }
  }
}

export function radiusSignInRequired(): ProviderRateLimits {
  return {
    provider: 'radius',
    session: null,
    weekly: null,
    monthly: null,
    prepaidBalance: null,
    extraUsage: null,
    updatedAt: Date.now(),
    error: 'Sign in to Radius in Pi',
    status: 'unavailable',
    usageMetadata: { source: 'web', failureKind: 'missing-credentials' }
  }
}

function radiusFailure(
  error: string,
  failureKind: UsageRateLimitFailureKind,
  status: 'error' | 'unavailable' = 'error',
  extra?: { retryAtMs?: number }
): ProviderRateLimits {
  return {
    provider: 'radius',
    session: null,
    weekly: null,
    monthly: null,
    prepaidBalance: null,
    extraUsage: null,
    updatedAt: Date.now(),
    error,
    status,
    usageMetadata: {
      source: 'web',
      failureKind,
      ...(extra?.retryAtMs ? { retryAtMs: extra.retryAtMs } : {})
    }
  }
}

type CachedReading = { at: number; reading: ProviderRateLimits }
const readingCache = new Map<string, CachedReading>()

/** Test seam: forget readings cached by a previous case. */
export function clearRadiusBalanceCache(): void {
  readingCache.clear()
}

async function fetchJson(url: string, access: string, signal: AbortSignal): Promise<unknown> {
  const response = await getRateLimitHttpClient().fetch(url, {
    method: 'GET',
    headers: { Authorization: `Bearer ${access}`, Accept: 'application/json' },
    redirect: 'error',
    credentials: 'omit',
    signal
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    const error = new Error(`HTTP ${response.status}`) as Error & { status?: number }
    error.status = response.status
    throw error
  }
  return readFetchResponseJsonWithinLimit<unknown>(response, RADIUS_MAX_RESPONSE_BYTES)
}

function failureFor(error: unknown): ProviderRateLimits {
  const status = (error as { status?: number } | null)?.status
  if (status === 401 || status === 403) {
    return radiusFailure(
      'Radius rejected the Pi sign-in. Run Pi once so it refreshes the login, then retry.',
      'stale-token'
    )
  }
  if (status === 429) {
    return radiusFailure('Radius balance request was rate-limited', 'rate-limited')
  }
  if (typeof status === 'number') {
    return radiusFailure(`Radius balance service returned HTTP ${status}`, 'server')
  }
  if (error instanceof SyntaxError) {
    return radiusFailure('Radius returned an invalid balance payload', 'parse')
  }
  return radiusFailure('Radius balance request failed', 'network')
}

function missingAuthReading(auth: RadiusAuthRead): ProviderRateLimits {
  if (auth.status === 'ready') {
    return radiusSignInRequired()
  }
  if (auth.reason === 'gateway-mismatch') {
    return radiusFailure(
      'This Radius sign-in is for another gateway. Sign in to Radius in Pi again.',
      'missing-credentials',
      'unavailable'
    )
  }
  return radiusSignInRequired()
}

export async function fetchRadiusRateLimits(options: {
  signal?: AbortSignal
  accountDir?: string
  env?: Readonly<Record<string, string | undefined>>
  now?: number
} = {}): Promise<ProviderRateLimits> {
  const now = options.now ?? Date.now()
  const env = options.env ?? process.env
  const auth = await readPiRadiusCredential(options.accountDir ?? resolvePiAccountDir(env), {
    now,
    env
  })
  if (auth.status !== 'ready') {
    return missingAuthReading(auth)
  }
  const { access, gateway } = auth.credential
  const cacheKey = createHash('sha256').update(`${gateway}\n${access}`).digest('hex')
  const cached = readingCache.get(cacheKey)
  if (cached && now - cached.at >= 0 && now - cached.at < RADIUS_BALANCE_CACHE_TTL_MS) {
    return { ...cached.reading }
  }
  const timeout = AbortSignal.timeout(RADIUS_REQUEST_TIMEOUT_MS)
  const requestSignal = options.signal
    ? AbortSignal.any([options.signal, timeout])
    : timeout
  try {
    const context = await fetchJson(`${gateway}/v1/context`, access, requestSignal)
    const organizationId = parseRadiusContextPayload(context)
    if (!organizationId) {
      return radiusFailure('Radius returned an invalid account context', 'parse')
    }
    const orgPath = `/v1/organizations/${encodeURIComponent(organizationId)}`
    const balance = parseRadiusBalancePayload(
      await fetchJson(`${gateway}${orgPath}/billing/balance`, access, requestSignal)
    )
    if (!balance) {
      return radiusFailure('Radius returned an invalid balance payload', 'parse')
    }
    // A member may read the balance without the billing summary; the balance stays authoritative.
    const summary = await fetchJson(`${gateway}${orgPath}/billing`, access, requestSignal)
      .then(parseRadiusSummaryPayload)
      .catch(() => null)
    // Budgets are an extra reading: a refused or unexpected budget payload never hides the balance.
    const budgetWindows = await fetchJson(
      `${gateway}${orgPath}/budgets/usage`,
      access,
      requestSignal
    )
      .then(radiusBudgetWindowsFromUsage)
      .catch(() => NO_RADIUS_BUDGET_WINDOWS)
    const planOverflow = await fetchJson(
      `${gateway}${orgPath}/billing/plan-overflow`,
      access,
      requestSignal
    )
      .then(parseRadiusPlanOverflowPayload)
      .catch(() => null)
    const reading = radiusReadingFromBilling(balance, summary, now, { budgetWindows, planOverflow })
    readingCache.set(cacheKey, { at: now, reading })
    return reading
  } catch (error) {
    if (timeout.aborted) {
      return radiusFailure('Radius balance request timed out', 'network')
    }
    return failureFor(error)
  }
}
