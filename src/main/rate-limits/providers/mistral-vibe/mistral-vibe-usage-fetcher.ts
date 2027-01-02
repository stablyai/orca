import { getRateLimitHttpClient } from '../../rate-limit-http-client'
import { createHash } from 'node:crypto'
import { readFetchResponseJsonWithinLimit } from '../../../../shared/network/fetch-response-body'
import type {
  ProviderRateLimits,
  RateLimitWindow,
  UsageRateLimitMetadata
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'
import { classifyThrownUsageRequestError } from '../usage-request-failure-kind'
import { parseUsageRetryAfterMs } from '../usage-retry-after'
import { isPlainRecord } from '../../../../shared/validation/plain-record'
import { isDefaultMacOSKeychainLocked } from '../../../antigravity/credentials/macos-default-keychain-lock'
import { readMistralVibeAccountViaAppServer } from './mistral-vibe-app-server-usage'
import { readMistralVibeCredential, type MistralVibeCredential } from './mistral-vibe-credentials'

// Vibe's footer gauge reads this public billing endpoint (vibe/app_server/_billing.py).
const BUDGET_URL = 'https://api.mistral.ai/v1/billing/budget'
const API_TIMEOUT_MS = 10_000
const MONTHLY_WINDOW_MINUTES = 43_200
// Vibe treats an ID token as stale 30s before expiry; it refreshes, Orca only reads.
const ID_TOKEN_SKEW_SECONDS = 30
const RUN_VIBE = 'Mistral Vibe session expired — run vibe, then retry usage.'

function result(
  status: ProviderRateLimits['status'],
  error: string | null,
  usageMetadata?: UsageRateLimitMetadata
): ProviderRateLimits {
  return {
    provider: 'mistral-vibe',
    session: null,
    weekly: null,
    monthly: null,
    updatedAt: Date.now(),
    error,
    status,
    ...(usageMetadata ? { usageMetadata } : {})
  }
}

function resetDescription(resetsAt: number | null): string | null {
  if (resetsAt === null) {
    return null
  }
  return new Date(resetsAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

/** Map `/v1/billing/budget`; a missing or zero allowance means the plan has no Vibe Code budget. */
export function mapMistralVibeBudgetResponse(data: unknown): ProviderRateLimits {
  if (isPlainRecord(data) && data.vibe_budget == null) {
    return result('unavailable', 'No Mistral Vibe budget on this account')
  }
  if (!isPlainRecord(data) || !isPlainRecord(data.vibe_budget)) {
    return result('error', 'Mistral Vibe usage response was invalid', { failureKind: 'parse' })
  }
  const { usage_percentage: usage, initial_budget: initial, reset_at: resetAt } = data.vibe_budget
  if (
    typeof usage !== 'number' ||
    !Number.isFinite(usage) ||
    typeof initial !== 'number' ||
    !Number.isFinite(initial)
  ) {
    return result('error', 'Mistral Vibe usage response was invalid', { failureKind: 'parse' })
  }
  if (initial <= 0) {
    return result('unavailable', 'No Mistral Vibe budget on this account')
  }
  return monthlyBudget(usage, resetAt)
}

function monthlyBudget(usage: number, resetAt: unknown): ProviderRateLimits {
  const parsedReset = typeof resetAt === 'string' ? Date.parse(resetAt) : Number.NaN
  const resetsAt = Number.isFinite(parsedReset) ? parsedReset : null
  const monthly: RateLimitWindow = {
    usedPercent: Math.min(100, Math.max(0, usage)),
    windowMinutes: MONTHLY_WINDOW_MINUTES,
    resetsAt,
    resetDescription: resetDescription(resetsAt)
  }
  return { ...result('ok', null, { source: 'web' }), monthly }
}

/** Map the `AccountView` that vibe-app-server's `account/read` returns. */
export function mapMistralVibeAccountView(account: unknown): ProviderRateLimits {
  if (!isPlainRecord(account) || typeof account.status !== 'string') {
    return result('error', 'Mistral Vibe usage response was invalid', { failureKind: 'parse' })
  }
  if (account.status === 'missing_key') {
    return result('unavailable', 'Not signed in to Mistral Vibe', {
      failureKind: 'missing-credentials'
    })
  }
  if (account.status === 'unauthorized') {
    return result('error', RUN_VIBE, { failureKind: 'delegated-refresh-required' })
  }
  if (account.status !== 'ready') {
    return result('error', 'Mistral Vibe could not read its account', { failureKind: 'network' })
  }
  const budget = account.budget
  if (budget == null) {
    return result('unavailable', 'No Mistral Vibe budget on this account')
  }
  if (
    !isPlainRecord(budget) ||
    typeof budget.usagePercentage !== 'number' ||
    !Number.isFinite(budget.usagePercentage)
  ) {
    return result('error', 'Mistral Vibe usage response was invalid', { failureKind: 'parse' })
  }
  return monthlyBudget(budget.usagePercentage, budget.resetAt)
}

/** Always defined, so a switch to a sign-in Orca can't read still drops another account's reading. */
function provenance(credential: MistralVibeCredential): string {
  // A sign-in with no readable identity gets a fixed marker: it never matches a real account's hash.
  const material =
    credential.kind === 'api-key'
      ? credential.apiKey
      : credential.kind === 'oidc'
        ? `${credential.session.organizationId}|${credential.session.workspaceId}`
        : `unidentified:${credential.kind}`
  return createHash('sha256').update(material).digest('hex').slice(0, 16)
}

function isIdTokenFresh(expiresAt: number | null): boolean {
  return expiresAt === null || expiresAt - Date.now() / 1000 > ID_TOKEN_SKEW_SECONDS
}

// A Keychain dialog the user ignored or denied would come back on every poll.
let heldRead: { itemAttributes: string; reading: ProviderRateLimits } | null = null

/** macOS browser sign-in: Vibe reads its own Keychain item, which may ask for access or to unlock it. */
async function readBudgetViaVibe(
  itemAttributes: string,
  options?: { signal?: AbortSignal; force?: boolean }
): Promise<ProviderRateLimits> {
  if (heldRead?.itemAttributes === itemAttributes && !options?.force) {
    return { ...heldRead.reading, updatedAt: Date.now() }
  }
  if (await isDefaultMacOSKeychainLocked()) {
    return result(
      'error',
      'Mistral Vibe usage is not available while the macOS Keychain is locked. Unlock it, then refresh usage.',
      { failureKind: 'keychain-unavailable' }
    )
  }
  const read = await readMistralVibeAccountViaAppServer(options?.signal)
  heldRead = null
  switch (read.status) {
    case 'ok':
      return mapMistralVibeAccountView(read.account)
    case 'unsupported':
      return result(
        'error',
        'Mistral Vibe usage needs Vibe 3.2.2 or newer. Update Vibe, then refresh usage.',
        { failureKind: 'cli-unavailable' }
      )
    case 'failed':
      return result('error', 'Mistral Vibe usage request failed', {
        failureKind: 'cli-unavailable'
      })
    case 'signed-out':
    case 'sign-in-stalled': {
      const reading =
        read.status === 'signed-out'
          ? result('error', RUN_VIBE, { failureKind: 'delegated-refresh-required' })
          : result(
              'error',
              'Vibe is still waiting for the macOS Keychain. Allow access if macOS asks, then refresh usage.',
              { failureKind: 'keychain-unavailable' }
            )
      heldRead = { itemAttributes, reading }
      return reading
    }
  }
}

/** Read the Vibe Code monthly budget with the credential the Vibe CLI uses.
 * Vibe owns OIDC refresh-token rotation: never refresh or write its keyring slot. */
export async function fetchMistralVibeRateLimits(options?: {
  signal?: AbortSignal
  force?: boolean
}): Promise<ProviderRateLimits> {
  const read = await readMistralVibeCredential({
    signal: options?.signal,
    force: options?.force
  })
  if (read.status === 'missing') {
    return result('unavailable', 'Not signed in to Mistral Vibe', {
      failureKind: 'missing-credentials'
    })
  }
  if (read.status === 'error') {
    return result('error', 'Unable to read the Mistral Vibe keyring', {
      failureKind: 'keychain-unavailable'
    })
  }
  const { credential } = read
  const credentialSource = credential.kind === 'api-key' ? credential.source : 'oidc'
  // Set before any early return so an account switch is known even when the new one can't be read.
  const authProvenance = provenance(credential)
  const metadata = (extra: UsageRateLimitMetadata = {}): UsageRateLimitMetadata => ({
    credentialSource,
    authProvenance,
    ...extra
  })
  if (credential.kind === 'oidc-unreadable') {
    const viaVibe = await readBudgetViaVibe(credential.itemAttributes, options)
    // Every outcome here carries one marker, so a failed read never looks like an account switch.
    return { ...viaVibe, usageMetadata: { ...viaVibe.usageMetadata, ...metadata() } }
  }
  if (
    credential.kind === 'oidc-without-tenant' ||
    (credential.kind === 'oidc' && !isIdTokenFresh(credential.session.idTokenExpiresAt))
  ) {
    // Same account: the stale policy keeps its last reading until Vibe refreshes the token.
    return result('error', RUN_VIBE, metadata({ failureKind: 'delegated-refresh-required' }))
  }
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (credential.kind === 'api-key') {
    headers.Authorization = `Bearer ${credential.apiKey}`
  } else {
    headers.Authorization = `Bearer ${credential.session.idToken}`
    headers['x-external-organization-id'] = credential.session.organizationId
    headers['x-external-workspace-id'] = credential.session.workspaceId
  }
  try {
    const res = await getRateLimitHttpClient().fetch(BUDGET_URL, {
      headers,
      redirect: 'error',
      credentials: 'omit',
      signal: abortSignalWithTimeout(options?.signal, API_TIMEOUT_MS)
    })
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined)
    }
    if (res.status === 401) {
      return result(
        'error',
        credential.kind === 'oidc' ? RUN_VIBE : 'Mistral API key was rejected (HTTP 401)',
        metadata({
          failureKind: credential.kind === 'oidc' ? 'delegated-refresh-required' : 'stale-token'
        })
      )
    }
    if (res.status === 403) {
      // /budget needs the see_org_inference_usage permission; org members may lack it.
      return result(
        'error',
        'Mistral Vibe usage needs permission to view organization usage',
        metadata({ failureKind: 'missing-scope' })
      )
    }
    if (res.status === 404) {
      return result('unavailable', 'No Mistral Vibe budget on this account', metadata())
    }
    if (res.status === 429) {
      const retryAfterMs = parseUsageRetryAfterMs(res.headers.get('retry-after'))
      return result(
        'error',
        'Mistral Vibe usage request was rate limited',
        metadata({
          failureKind: 'rate-limited',
          ...(retryAfterMs !== null ? { retryAtMs: Date.now() + retryAfterMs } : {})
        })
      )
    }
    if (!res.ok) {
      return result(
        'error',
        `Mistral Vibe usage request failed (HTTP ${res.status})`,
        metadata({ failureKind: res.status >= 500 ? 'server' : 'unknown' })
      )
    }
    const mapped = mapMistralVibeBudgetResponse(
      await readFetchResponseJsonWithinLimit(res, 64 * 1024)
    )
    return { ...mapped, usageMetadata: { ...mapped.usageMetadata, ...metadata() } }
  } catch (err) {
    return result(
      'error',
      'Mistral Vibe usage request failed',
      metadata({ failureKind: classifyThrownUsageRequestError(err) })
    )
  }
}
