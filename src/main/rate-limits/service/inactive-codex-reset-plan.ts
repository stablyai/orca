import { decodeAccountCooldownKey } from '#shared/agent-accounts/account-cooldown-codec'
import {
  isCodexUsageSignInRequired,
  isCodexUsageUnavailable
} from '#shared/agent-accounts/codex/codex-auth-errors'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '#shared/agent-accounts/host-system-default-usage'
import { validResetAt } from '#shared/agent-usage/rate-limits/rate-limit-reset-format'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { usageSignedOutAt } from '#shared/agent-usage/rate-limits/usage-sign-out'
import { isWslDistroNotRunningRefusal } from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import type { AccountCooldowns } from '#shared/settings/host-owned-settings'
import {
  INACTIVE_CODEX_PROBE_STAGGER_MS,
  MIN_REFETCH_MS,
  STALE_THRESHOLD_MS,
  type InactiveCodexAccountInfo
} from './service-types'

const INACTIVE_CODEX_RESET_SETTLE_MS = 15_000
const INACTIVE_CODEX_RESET_BUDGET_WINDOW_MS = 60_000
export const INACTIVE_CODEX_RESET_MAX_PROBES_PER_WINDOW = 4
export const INACTIVE_CODEX_SKIPPED_HOME_RETRY_MS = 30_000

type AccountCooldownEntry = {
  bucket: string
  until: number
}

export type ResetCandidate = {
  windowKey: string
  resetsAt: number
}

export type RememberedOkResets = {
  updatedAt: number
  loginIdentity: string | undefined
  authProvenance: string | undefined
  candidates: readonly ResetCandidate[]
}

type CooldownSettingsSlice = {
  accountCooldowns?: AccountCooldowns
  accountFallbackCooldowns?: AccountCooldowns
}

export function watermarkKey(accountId: string, windowKey: string): string {
  return `${accountId}\0${windowKey}`
}

function cooldownAccountId(key: string): { accountId: string; bucket: string } | null {
  const decoded = decodeAccountCooldownKey('codex', key)
  if (!decoded) {
    return null
  }
  const accountId =
    decoded.payer.kind === 'managed' ? decoded.payer.id : HOST_SYSTEM_DEFAULT_USAGE_IDS.codex
  return { accountId, bucket: decoded.bucket }
}

function indexCodexCooldownsByAccount(
  cooldowns: Readonly<Record<string, number>> | undefined
): Map<string, AccountCooldownEntry[]> {
  const byAccount = new Map<string, Map<string, number>>()
  for (const [key, until] of Object.entries(cooldowns ?? {})) {
    const reset = validResetAt(until)
    if (reset === null) {
      continue
    }
    const parsed = cooldownAccountId(key)
    if (!parsed) {
      continue
    }
    let buckets = byAccount.get(parsed.accountId)
    if (!buckets) {
      buckets = new Map<string, number>()
      byAccount.set(parsed.accountId, buckets)
    }
    const prev = buckets.get(parsed.bucket)
    if (prev === undefined || reset > prev) {
      buckets.set(parsed.bucket, reset)
    }
  }
  const result = new Map<string, AccountCooldownEntry[]>()
  for (const [accountId, buckets] of byAccount) {
    result.set(
      accountId,
      [...buckets].map(([bucket, until]) => ({ bucket, until }))
    )
  }
  return result
}

function extractWindowResetCandidates(reading: ProviderRateLimits): ResetCandidate[] {
  const candidates: ResetCandidate[] = []
  const namedWindows: readonly (readonly [string, number | null | undefined])[] = [
    ['session', reading.session?.resetsAt],
    ['weekly', reading.weekly?.resetsAt],
    ['fableWeekly', reading.fableWeekly?.resetsAt],
    ['monthly', reading.monthly?.resetsAt]
  ]
  for (const [windowKey, raw] of namedWindows) {
    const reset = validResetAt(raw)
    if (reset !== null && reset > reading.updatedAt) {
      candidates.push({ windowKey, resetsAt: reset })
    }
  }
  for (let i = 0; i < (reading.buckets?.length ?? 0); i += 1) {
    const bucket = reading.buckets?.[i]
    const reset = validResetAt(bucket?.resetsAt)
    if (bucket && reset !== null && reset > reading.updatedAt) {
      candidates.push({ windowKey: `bucket:${bucket.id ?? bucket.name ?? i}`, resetsAt: reset })
    }
  }
  return candidates
}

export function extractRememberedOkResets(reading: ProviderRateLimits): RememberedOkResets {
  return {
    updatedAt: reading.updatedAt,
    loginIdentity: reading.usageMetadata?.loginIdentity,
    authProvenance: reading.usageMetadata?.authProvenance,
    candidates: extractWindowResetCandidates(reading)
  }
}

export function hasRememberedLoginChanged(
  remembered: RememberedOkResets,
  reading: ProviderRateLimits
): boolean {
  const nextLogin = reading.usageMetadata?.loginIdentity
  const nextProvenance = reading.usageMetadata?.authProvenance
  return (
    (remembered.loginIdentity !== undefined &&
      nextLogin !== undefined &&
      remembered.loginIdentity !== nextLogin) ||
    (remembered.authProvenance !== undefined &&
      nextProvenance !== undefined &&
      remembered.authProvenance !== nextProvenance)
  )
}

export function shouldClearRememberedResets(
  reading: ProviderRateLimits,
  remembered: RememberedOkResets | undefined
): boolean {
  if (
    usageSignedOutAt(reading) !== undefined ||
    isCodexUsageSignInRequired(reading) ||
    isCodexUsageUnavailable(reading) ||
    (reading.status === 'unavailable' && !isWslDistroNotRunningRefusal(reading.error))
  ) {
    return true
  }
  return Boolean(remembered && hasRememberedLoginChanged(remembered, reading))
}

function collectInactiveCodexResetCandidates(args: {
  reading: ProviderRateLimits | undefined
  remembered: RememberedOkResets | undefined
  cooldowns: readonly AccountCooldownEntry[] | undefined
  startedAt: number
}): ResetCandidate[] {
  const { reading, remembered, cooldowns, startedAt } = args
  const candidates: ResetCandidate[] = []
  const seenWindows = new Set<string>()

  // Accept unexpired windows from both ok readings and stale-retained error readings.
  if (reading && (reading.status === 'ok' || reading.status === 'error')) {
    for (const candidate of extractWindowResetCandidates(reading)) {
      seenWindows.add(candidate.windowKey)
      candidates.push(candidate)
    }
  }

  // Keep later future resets remembered from the last ok reading when an error reading drops windows.
  if (reading?.status !== 'ok' && remembered) {
    for (const candidate of remembered.candidates) {
      if (!seenWindows.has(candidate.windowKey)) {
        seenWindows.add(candidate.windowKey)
        candidates.push(candidate)
      }
    }
  }

  // Cooldown floor stays anchored to the last ok reading or service start, never an error reading.
  const lastOkAt = reading?.status === 'ok' ? reading.updatedAt : remembered?.updatedAt
  const cooldownFloor = lastOkAt ?? startedAt
  for (const entry of cooldowns ?? []) {
    if (entry.until > cooldownFloor) {
      candidates.push({ windowKey: `cooldown:${entry.bucket}`, resetsAt: entry.until })
    }
  }

  return candidates
}

export function pruneRecentProbeStarts(starts: readonly number[], now: number): number[] {
  return starts.filter((ts) => ts <= now && ts > now - INACTIVE_CODEX_RESET_BUDGET_WINDOW_MS)
}

export function planNextInactiveCodexReset(args: {
  now: number
  startedAt: number
  accounts: readonly InactiveCodexAccountInfo[]
  cache: ReadonlyMap<string, ProviderRateLimits>
  rememberedOkResets: ReadonlyMap<string, RememberedOkResets>
  cooldowns: Readonly<Record<string, number>> | undefined
  attemptedWatermarks: ReadonlyMap<string, number>
  lastAttemptAt: ReadonlyMap<string, number>
  refusedAt: ReadonlyMap<string, number>
  skippedUntil: ReadonlyMap<string, number>
  lastProbeFinishedAt: number
  recentProbeStarts: readonly number[]
  busy: boolean
}): { at: number; accountId?: string; candidates?: ResetCandidate[] } {
  if (args.busy || args.accounts.length === 0) {
    return { at: Infinity }
  }
  const { now, startedAt } = args
  const staggerFloor =
    args.lastProbeFinishedAt > 0 && args.lastProbeFinishedAt <= now
      ? args.lastProbeFinishedAt + INACTIVE_CODEX_PROBE_STAGGER_MS
      : 0
  const recent = pruneRecentProbeStarts(args.recentProbeStarts, now)
  const budgetFloor =
    recent.length >= INACTIVE_CODEX_RESET_MAX_PROBES_PER_WINDOW
      ? recent[0] + INACTIVE_CODEX_RESET_BUDGET_WINDOW_MS
      : 0
  const cooldownsByAccount = indexCodexCooldownsByAccount(args.cooldowns)

  let at = Infinity
  let selectedAccountId: string | undefined
  let selectedCandidates: ResetCandidate[] | undefined

  for (const account of args.accounts) {
    if (account.signedOut) {
      continue
    }
    const reading = args.cache.get(account.id)
    if (reading && usageSignedOutAt(reading) !== undefined) {
      continue
    }
    const candidates = collectInactiveCodexResetCandidates({
      reading,
      remembered: args.rememberedOkResets.get(account.id),
      cooldowns: cooldownsByAccount.get(account.id),
      startedAt
    })
    if (candidates.length === 0) {
      continue
    }
    const readingCheckedAt =
      reading?.status === 'ok' || reading?.status === 'error' ? reading.updatedAt : 0
    const attemptCheckedAt = args.lastAttemptAt.get(account.id) ?? 0
    const checked = Math.max(readingCheckedAt, attemptCheckedAt)
    const accountFloor = checked > 0 && checked <= now ? checked + MIN_REFETCH_MS : 0
    const retryFloor = reading?.usageMetadata?.retryAtMs ?? 0
    const refused = args.refusedAt.get(account.id) ?? 0
    const refusedFloor = refused > 0 && refused <= now ? refused + STALE_THRESHOLD_MS : 0
    const rawSkippedFloor = args.skippedUntil.get(account.id) ?? 0
    const skippedFloor =
      rawSkippedFloor > now && rawSkippedFloor - now <= INACTIVE_CODEX_SKIPPED_HOME_RETRY_MS
        ? rawSkippedFloor
        : 0

    for (const candidate of candidates) {
      const watermark = args.attemptedWatermarks.get(watermarkKey(account.id, candidate.windowKey))
      if (watermark !== undefined && candidate.resetsAt <= watermark) {
        continue
      }
      const due = Math.max(
        candidate.resetsAt + INACTIVE_CODEX_RESET_SETTLE_MS,
        accountFloor,
        staggerFloor,
        budgetFloor,
        retryFloor,
        refusedFloor,
        skippedFloor
      )
      if (due < at) {
        at = due
        selectedAccountId = account.id
        selectedCandidates = candidates
      }
    }
  }

  return selectedAccountId
    ? { at, accountId: selectedAccountId, candidates: selectedCandidates }
    : { at: Infinity }
}

/** Removes expired cooldown marks for one refreshed Codex account while leaving active marks and sibling accounts intact. */
export function pruneExpiredCodexAccountCooldowns(
  settings: CooldownSettingsSlice,
  accountId: string,
  now: number
): Pick<CooldownSettingsSlice, 'accountCooldowns' | 'accountFallbackCooldowns'> | null {
  const dropExpired = (
    map: Readonly<Record<string, number>> | undefined
  ): Record<string, number> | undefined => {
    if (!map) {
      return undefined
    }
    let changed = false
    const next: Record<string, number> = {}
    for (const [key, until] of Object.entries(map)) {
      const parsed = cooldownAccountId(key)
      if (parsed?.accountId === accountId && (!Number.isFinite(until) || until <= now)) {
        changed = true
        continue
      }
      next[key] = until
    }
    return changed ? next : undefined
  }

  const nextCooldowns = dropExpired(settings.accountCooldowns?.codex)
  const nextFallbacks = dropExpired(settings.accountFallbackCooldowns?.codex)
  if (!nextCooldowns && !nextFallbacks) {
    return null
  }
  return {
    ...(nextCooldowns
      ? { accountCooldowns: { ...settings.accountCooldowns, codex: nextCooldowns } }
      : {}),
    ...(nextFallbacks
      ? { accountFallbackCooldowns: { ...settings.accountFallbackCooldowns, codex: nextFallbacks } }
      : {})
  }
}
