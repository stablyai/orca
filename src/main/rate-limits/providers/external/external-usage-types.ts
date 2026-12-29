import { errorMessage } from '#shared/errors/error-message'
import {
  toExternalAntigravityAccountId,
  type ExternalUsageAccountLookupHint,
  type ExternalUsageAccountPreview,
  type ExternalUsageProvider
} from '#shared/agent-usage/rate-limits/external-usage-source-types'
import type {
  AntigravityAccountUsage,
  ProviderRateLimits,
  RateLimitWindow,
  UsageReadingAccount
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { AntigravityUsageBucket } from '../antigravity/antigravity-usage-response'

export type NormalizedExternalUsageEntry = {
  provider: ExternalUsageProvider
  id: string
  accountLabel: string | null
  displayName: string
  status: 'ready' | 'error'
  error: string | null
  fetchedAtMs: number | null
  planType: string | null
  session: RateLimitWindow | null
  weekly: RateLimitWindow | null
  fableWeekly: RateLimitWindow | null
  buckets: AntigravityUsageBucket[]
}

export type ExternalUsageSnapshot = {
  entries: NormalizedExternalUsageEntry[]
  fetchedAtMs: number
}

export const EXTERNAL_USAGE_CREDENTIAL_SOURCE = 'external-command'

/** Parses command stdout; a non-JSON reply is a command failure, never an empty result. */
export function parseExternalUsageJson(rawJson: string, format: string): unknown {
  try {
    return JSON.parse(rawJson)
  } catch (error) {
    throw new Error(`External usage output is not valid ${format} JSON: ${errorMessage(error)}`)
  }
}

export function describeJsonValue(value: unknown): string {
  return Array.isArray(value) ? 'an array' : value === null ? 'null' : typeof value
}

export function normExternalValue(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase()
}

export function parseExternalTimestampMs(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw > 1e12 ? raw : raw * 1000
  }
  if (typeof raw !== 'string' || !raw.trim()) {
    return null
  }
  const parsed = Date.parse(raw)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

export function normalizeExternalPlanType(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null
  }
  const lower = raw.trim().toLowerCase()
  for (const plan of ['pro', 'max', 'plus', 'team', 'enterprise', 'free']) {
    if (lower.includes(plan)) {
      return plan
    }
  }
  return lower.length > 0 ? raw.trim() : null
}

export function extractExternalAccountLabel(id: string): string | null {
  const at = id.indexOf('@')
  if (at !== -1) {
    const label = id.slice(at + 1).trim()
    return label.length > 0 ? label : null
  }
  if (id.startsWith('custom:')) {
    const label = id.slice('custom:'.length).trim()
    return label.length > 0 ? label : null
  }
  return null
}

function displayNameTail(displayName: string): string {
  const parts = displayName.split('·')
  return normExternalValue(parts.length > 1 ? parts.at(-1) : displayName)
}

export function matchExternalUsageEntry(
  entries: readonly NormalizedExternalUsageEntry[],
  hint: ExternalUsageAccountLookupHint,
  explicitSelector?: string
): NormalizedExternalUsageEntry | null {
  if (entries.length === 0) {
    return null
  }
  const selector = normExternalValue(explicitSelector)
  if (selector) {
    return (
      entries.find(
        (e) =>
          normExternalValue(e.id) === selector ||
          normExternalValue(e.accountLabel) === selector ||
          normExternalValue(e.displayName) === selector ||
          displayNameTail(e.displayName) === selector
      ) ?? null
    )
  }
  const byLabel = (candidate: string): NormalizedExternalUsageEntry | undefined =>
    entries.find(
      (e) =>
        normExternalValue(e.id) === candidate ||
        normExternalValue(e.accountLabel) === candidate ||
        (e.accountLabel !== null && displayNameTail(e.displayName) === candidate)
    )
  const email = normExternalValue(hint.email)
  const localPart = email.includes('@') ? email.slice(0, email.indexOf('@')) : ''
  const candidates = [
    normExternalValue(hint.displayName),
    email,
    localPart,
    normExternalValue(hint.organizationName),
    normExternalValue(hint.accountId)
  ]
  for (const candidate of candidates) {
    const match = candidate ? byLabel(candidate) : undefined
    if (match) {
      return match
    }
  }
  if (hint.accountId === null) {
    const def = entries.find((e) => {
      const lbl = normExternalValue(e.accountLabel)
      return e.accountLabel === null || lbl === 'default' || lbl === 'principal'
    })
    if (def) {
      return def
    }
  }
  if (localPart && entries[0]?.provider === 'antigravity') {
    const prefixed = entries.filter((e) => {
      const lbl = normExternalValue(e.accountLabel)
      if (!lbl.startsWith('agy-')) {
        return false
      }
      const stripped = lbl.slice(4)
      return Boolean(stripped) && (localPart === stripped || localPart.startsWith(stripped))
    })
    if (prefixed.length === 1) {
      return prefixed[0]!
    }
  }
  // Why: a labeled entry that matched nothing above belongs to some other account.
  const ready = entries.filter(
    (e) => e.status === 'ready' && (hint.accountId === null || e.accountLabel === null)
  )
  return ready.length === 1 ? ready[0]! : null
}

function toExternalReadingAccount(hint: ExternalUsageAccountLookupHint): UsageReadingAccount {
  return {
    accountId: hint.accountId,
    runtime: hint.runtime ?? 'host',
    wslDistro: hint.runtime === 'wsl' ? (hint.wslDistro ?? null) : null
  }
}

/** An unavailable reading attributed to the external command, so its cause reaches the UI. */
export function toExternalUsageErrorReading(
  provider: ExternalUsageProvider,
  error: string,
  hint: ExternalUsageAccountLookupHint,
  provenance: string,
  updatedAt: number
): ProviderRateLimits {
  return {
    provider,
    session: null,
    weekly: null,
    ...(provider === 'antigravity' ? { buckets: [] } : {}),
    updatedAt,
    error,
    status: 'error',
    usageMetadata: {
      source: 'cli',
      attemptedSources: ['cli'],
      failureKind: 'usage-unavailable',
      credentialSource: EXTERNAL_USAGE_CREDENTIAL_SOURCE,
      authProvenance: provenance,
      ...(provider !== 'antigravity' ? { attemptedAccount: toExternalReadingAccount(hint) } : {})
    }
  }
}

export function toProviderRateLimitsFromExternal(
  entry: NormalizedExternalUsageEntry,
  hint: ExternalUsageAccountLookupHint,
  provenance: string,
  now = Date.now()
): ProviderRateLimits {
  const updatedAt = entry.fetchedAtMs ?? now
  const hasData = Boolean(
    entry.session || entry.weekly || entry.fableWeekly || entry.buckets.length > 0
  )
  if (entry.status !== 'ready' || !hasData) {
    const error = entry.error ?? `Usage for ${entry.provider} is unavailable from external command.`
    return {
      ...toExternalUsageErrorReading(entry.provider, error, hint, provenance, updatedAt),
      ...(entry.planType ? { planType: entry.planType } : {})
    }
  }
  const readingAccount = toExternalReadingAccount(hint)
  return {
    provider: entry.provider,
    session: entry.session,
    weekly: entry.weekly,
    ...(entry.fableWeekly ? { fableWeekly: entry.fableWeekly } : {}),
    ...(entry.provider === 'antigravity' ? { buckets: entry.buckets } : {}),
    ...(entry.planType ? { planType: entry.planType } : {}),
    updatedAt,
    error: null,
    status: 'ok',
    usageMetadata: {
      source: 'cli',
      attemptedSources: ['cli'],
      lastSuccessfulSource: 'cli',
      credentialSource: EXTERNAL_USAGE_CREDENTIAL_SOURCE,
      authProvenance: provenance,
      ...(entry.provider !== 'antigravity'
        ? { readingAccount, attemptedAccount: readingAccount }
        : {})
    }
  }
}

function dropExpiredWindows(limits: ProviderRateLimits, now: number): ProviderRateLimits {
  const keep = (w: RateLimitWindow | null | undefined) =>
    w && (w.resetsAt === null || w.resetsAt > now) ? w : null
  return {
    ...limits,
    session: keep(limits.session),
    weekly: keep(limits.weekly),
    ...(limits.fableWeekly !== undefined ? { fableWeekly: keep(limits.fableWeekly) } : {})
  }
}

export function mergeClaudePassiveWithExternal(
  external: ProviderRateLimits,
  liveClaudeUsage: ProviderRateLimits | null,
  now: number
): ProviderRateLimits {
  const live = liveClaudeUsage ? dropExpiredWindows(liveClaudeUsage, now) : null
  if (!live || (!live.session && !live.weekly)) {
    return external
  }
  if (external.status !== 'ok') {
    return live
  }
  const preferLive = live.updatedAt >= external.updatedAt
  return {
    ...external,
    session: preferLive ? (live.session ?? external.session) : (external.session ?? live.session),
    weekly: preferLive ? (live.weekly ?? external.weekly) : (external.weekly ?? live.weekly),
    fableWeekly: external.fableWeekly ?? live.fableWeekly,
    planType: external.planType ?? live.planType,
    updatedAt: Math.max(live.updatedAt, external.updatedAt),
    error: null,
    status: 'ok',
    usageMetadata: {
      ...external.usageMetadata,
      source: preferLive ? 'live-session' : 'cli',
      lastSuccessfulSource: preferLive ? 'live-session' : 'cli'
    }
  }
}

export function isExternalUsageReading(reading: ProviderRateLimits | null): boolean {
  return reading?.usageMetadata?.credentialSource === EXTERNAL_USAGE_CREDENTIAL_SOURCE
}

export function findExternalEntryForAntigravityAccount(
  entries: readonly NormalizedExternalUsageEntry[],
  account: Pick<AntigravityAccountUsage, 'accountId' | 'email' | 'displayName'> | null,
  accountSelector?: string
): NormalizedExternalUsageEntry | null {
  return matchExternalUsageEntry(
    entries,
    {
      accountId: account?.accountId ?? null,
      email: account?.email,
      displayName: account?.displayName
    },
    accountSelector
  )
}

/** A row for an account only the external command reports; rebuilt from every new snapshot. */
export function toExternalAntigravityAccountRow(
  entry: NormalizedExternalUsageEntry,
  now: number
): AntigravityAccountUsage {
  const accountId = toExternalAntigravityAccountId(entry.id)
  return {
    accountId,
    email: null,
    displayName: entry.accountLabel ?? entry.displayName,
    active: false,
    rateLimits: toProviderRateLimitsFromExternal(entry, { accountId }, 'external', now)
  }
}

export function toExternalAccountsPreview(
  entries: readonly NormalizedExternalUsageEntry[]
): ExternalUsageAccountPreview[] {
  return entries.map((entry) => ({
    id: entry.id,
    label: entry.accountLabel ?? entry.displayName,
    status: entry.status,
    sessionPercent: entry.session?.usedPercent ?? null,
    weeklyPercent: entry.weekly?.usedPercent ?? null
  }))
}
