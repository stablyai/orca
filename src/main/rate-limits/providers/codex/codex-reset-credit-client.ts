import type {
  CodexRateLimitResetOutcome,
  ProviderRateLimits
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { cancelUnreadResponseBody } from '../../../lib/unread-response-body'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'
import {
  CODEX_BACKEND_TIMEOUT_MS,
  getCodexBackendAuthHeaders,
  type CodexBackendRequest
} from './codex-backend-auth'
import type { CodexRateLimitFetchOptions } from './codex-rate-limit-fetch-options'

const REDEEM_BACKEND_TIMEOUT_MS = 30_000

export type RateLimitResetCredits = {
  availableCount: number
  totalEarnedCount?: number
  nextExpiresAt?: number | null
  credits?: {
    id?: string
    status: string
    expiresAt: number | null
    grantedAt: number | null
  }[]
}

export type RpcRateLimitResetCredits = {
  availableCount?: number
  totalEarnedCount?: number
  nextExpiresAt?: number | null
  credits?: {
    id?: string
    status?: string
    expiresAt?: number | string | null
    grantedAt?: number | string | null
  }[]
} | null

type BackendRateLimitResetCreditsResponse = {
  available_count?: number
  total_earned_count?: number
  credits?: {
    id?: string
    status?: string
    expires_at?: string | null
    granted_at?: string | null
  }[]
}

function parseCreditTimestamp(value: number | string | null | undefined): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value < 10_000_000_000 ? value * 1000 : value
  }
  if (typeof value !== 'string' || !value.trim()) {
    return null
  }
  const trimmed = value.trim()
  const numeric = Number(trimmed)
  if (Number.isFinite(numeric)) {
    return numeric < 10_000_000_000 ? numeric * 1000 : numeric
  }
  const timestamp = Date.parse(trimmed)
  return Number.isFinite(timestamp) ? timestamp : null
}

function normalizeCreditStatus(status: string | undefined): string {
  return status?.toLowerCase() ?? 'unknown'
}

function nextAvailableCreditExpiry(
  credits: RateLimitResetCredits['credits'] | undefined
): number | null {
  const expiries =
    credits
      ?.filter((credit) => credit.status === 'available')
      .map((credit) => credit.expiresAt)
      .filter((expiresAt): expiresAt is number => typeof expiresAt === 'number')
      .sort((a, b) => a - b) ?? []
  return expiries[0] ?? null
}

export function mapRpcRateLimitResetCredits(
  raw: RpcRateLimitResetCredits | undefined
): RateLimitResetCredits | null | undefined {
  if (!raw) {
    return raw
  }
  if (typeof raw.availableCount !== 'number' || !Number.isFinite(raw.availableCount)) {
    return null
  }
  const credits = raw.credits?.map((credit) => ({
    ...(credit.id ? { id: credit.id } : {}),
    status: normalizeCreditStatus(credit.status),
    expiresAt: parseCreditTimestamp(credit.expiresAt),
    grantedAt: parseCreditTimestamp(credit.grantedAt)
  }))
  return {
    availableCount: Math.max(0, Math.floor(raw.availableCount)),
    ...(typeof raw.totalEarnedCount === 'number' && Number.isFinite(raw.totalEarnedCount)
      ? { totalEarnedCount: Math.max(0, Math.floor(raw.totalEarnedCount)) }
      : {}),
    nextExpiresAt: parseCreditTimestamp(raw.nextExpiresAt) ?? nextAvailableCreditExpiry(credits),
    ...(credits ? { credits } : {})
  }
}

export function mapBackendRateLimitResetCredits(
  raw: BackendRateLimitResetCreditsResponse | null | undefined
): RateLimitResetCredits | null | undefined {
  if (!raw) {
    return raw
  }
  const credits = raw.credits?.map((credit) => ({
    ...(credit.id ? { id: credit.id } : {}),
    status: normalizeCreditStatus(credit.status),
    expiresAt: parseCreditTimestamp(credit.expires_at),
    grantedAt: parseCreditTimestamp(credit.granted_at)
  }))
  const availableCount =
    typeof raw.available_count === 'number' && Number.isFinite(raw.available_count)
      ? raw.available_count
      : (credits?.filter((credit) => credit.status === 'available').length ?? null)
  if (availableCount === null) {
    return null
  }
  return {
    availableCount: Math.max(0, Math.floor(availableCount)),
    ...(typeof raw.total_earned_count === 'number' && Number.isFinite(raw.total_earned_count)
      ? { totalEarnedCount: Math.max(0, Math.floor(raw.total_earned_count)) }
      : {}),
    nextExpiresAt: nextAvailableCreditExpiry(credits),
    ...(credits ? { credits } : {})
  }
}

function hasCompleteRateLimitResetCredits(
  credits: RateLimitResetCredits | null | undefined
): boolean {
  return Boolean(credits && (credits.availableCount === 0 || credits.nextExpiresAt != null))
}

async function fetchBackendRateLimitResetCredits(
  request: CodexBackendRequest,
  options?: CodexRateLimitFetchOptions
): Promise<RateLimitResetCredits | null> {
  if (options?.signal?.aborted) {
    return null
  }
  const signal = abortSignalWithTimeout(options?.signal, CODEX_BACKEND_TIMEOUT_MS)
  const headers = await getCodexBackendAuthHeaders(options, signal)
  if (!headers || signal.aborted) {
    return null
  }
  const response = await request('https://chatgpt.com/backend-api/wham/rate-limit-reset-credits', {
    headers,
    signal
  })
  if (!response.ok) {
    console.warn('[codex-reset-credits] read failed', { status: response.status })
    await cancelUnreadResponseBody(response)
    return null
  }
  const payload = (await response.json()) as BackendRateLimitResetCreditsResponse
  const mapped = mapBackendRateLimitResetCredits(payload) ?? null
  if (mapped === null) {
    console.warn('[codex-reset-credits] read failed: invalid payload')
  }
  return mapped
}

export async function supplementCodexRateLimitResetCredits(
  limits: ProviderRateLimits,
  request: CodexBackendRequest,
  options?: CodexRateLimitFetchOptions
): Promise<ProviderRateLimits> {
  if (
    options?.signal?.aborted ||
    limits.provider !== 'codex' ||
    hasCompleteRateLimitResetCredits(limits.rateLimitResetCredits)
  ) {
    return limits
  }
  try {
    const rateLimitResetCredits = await fetchBackendRateLimitResetCredits(request, options)
    return rateLimitResetCredits === null ? limits : { ...limits, rateLimitResetCredits }
  } catch (error) {
    if (!options?.signal?.aborted) {
      console.warn('[codex-reset-credits] read failed', {
        error: error instanceof Error ? error.name : 'unknown'
      })
    }
    return limits
  }
}

export function mapRpcConsumeOutcome(result: unknown): CodexRateLimitResetOutcome {
  const outcome =
    result !== null && typeof result === 'object' && 'outcome' in result
      ? result.outcome
      : undefined
  if (
    outcome === 'reset' ||
    outcome === 'nothingToReset' ||
    outcome === 'noCredit' ||
    outcome === 'alreadyRedeemed'
  ) {
    return outcome
  }
  throw new Error(
    `Unknown Codex reset outcome: ${typeof outcome === 'string' ? outcome : 'missing'}`
  )
}

function mapBackendConsumeOutcome(code: string | undefined): CodexRateLimitResetOutcome {
  if (code === 'reset') {
    return 'reset'
  }
  if (code === 'nothing_to_reset') {
    return 'nothingToReset'
  }
  if (code === 'no_credit') {
    return 'noCredit'
  }
  if (code === 'already_redeemed') {
    return 'alreadyRedeemed'
  }
  throw new Error(`Unknown Codex reset outcome: ${code ?? 'missing'}`)
}

export async function consumeCodexRateLimitResetCreditFromBackend(
  options: {
    codexHomePath?: string | null
    idempotencyKey: string
    creditId?: string
  },
  request: CodexBackendRequest
): Promise<CodexRateLimitResetOutcome> {
  if (!options.idempotencyKey.trim()) {
    throw new Error('Codex reset idempotency key is required')
  }
  const signal = AbortSignal.timeout(REDEEM_BACKEND_TIMEOUT_MS)
  const headers = await getCodexBackendAuthHeaders(options, signal)
  if (!headers) {
    throw new Error('Codex not signed in')
  }
  const response = await request(
    'https://chatgpt.com/backend-api/wham/rate-limit-reset-credits/consume',
    {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        redeem_request_id: options.idempotencyKey,
        credit_id: options.creditId
      }),
      signal
    }
  )
  if (!response.ok) {
    await cancelUnreadResponseBody(response)
    throw new Error(`Codex reset failed: HTTP ${response.status}`)
  }
  const payload = (await response.json()) as { code?: string }
  return mapBackendConsumeOutcome(payload.code)
}
