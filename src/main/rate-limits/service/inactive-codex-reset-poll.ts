import { decodeAccountCooldownKey } from '#shared/agent-accounts/account-cooldown-codec'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '#shared/agent-accounts/host-system-default-usage'
import { validResetAt } from '#shared/agent-usage/rate-limits/rate-limit-reset-format'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { usageSignedOutAt } from '#shared/agent-usage/rate-limits/usage-sign-out'
import type { AccountCooldowns } from '#shared/settings/host-owned-settings'
import { isBackgroundRefreshSuspended } from '../../power/system-power-lifecycle'
import type { InactiveCodexUsage } from './inactive-codex-usage'
import type { ProviderUsageGate } from './provider-usage-gate'
import {
  INACTIVE_CODEX_PROBE_STAGGER_MS,
  MAX_POLL_MS,
  MIN_REFETCH_MS,
  STALE_THRESHOLD_MS,
  type InactiveCodexAccountInfo
} from './service-types'

const INACTIVE_CODEX_RESET_SETTLE_MS = 15_000
const INACTIVE_CODEX_RESET_BUDGET_WINDOW_MS = 60_000
export const INACTIVE_CODEX_RESET_MAX_PROBES_PER_WINDOW = 4

type AccountCooldownEntry = {
  bucket: string
  until: number
}

type ResetCandidate = {
  windowKey: string
  resetsAt: number
}

type CooldownSettingsSlice = {
  accountCooldowns?: AccountCooldowns
  accountFallbackCooldowns?: AccountCooldowns
}

function watermarkKey(accountId: string, windowKey: string): string {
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

function collectInactiveCodexResetCandidates(args: {
  reading: ProviderRateLimits | undefined
  cooldowns: readonly AccountCooldownEntry[] | undefined
  startedAt: number
}): ResetCandidate[] {
  const { reading, cooldowns, startedAt } = args
  const candidates: ResetCandidate[] = []
  const okReading = reading?.status === 'ok' ? reading : null

  if (okReading) {
    const namedWindows: readonly (readonly [string, number | null | undefined])[] = [
      ['session', okReading.session?.resetsAt],
      ['weekly', okReading.weekly?.resetsAt],
      ['fableWeekly', okReading.fableWeekly?.resetsAt],
      ['monthly', okReading.monthly?.resetsAt]
    ]
    for (const [windowKey, raw] of namedWindows) {
      const reset = validResetAt(raw)
      if (reset !== null && reset > okReading.updatedAt) {
        candidates.push({ windowKey, resetsAt: reset })
      }
    }
    for (let i = 0; i < (okReading.buckets?.length ?? 0); i += 1) {
      const bucket = okReading.buckets?.[i]
      const reset = validResetAt(bucket?.resetsAt)
      if (bucket && reset !== null && reset > okReading.updatedAt) {
        candidates.push({ windowKey: `bucket:${bucket.id ?? bucket.name ?? i}`, resetsAt: reset })
      }
    }
  }

  // Cooldowns with no newer ok reading count only if active at/after service start, avoiding stale boot probes.
  const cooldownFloor = okReading ? okReading.updatedAt : startedAt
  for (const entry of cooldowns ?? []) {
    if (entry.until > cooldownFloor) {
      candidates.push({ windowKey: `cooldown:${entry.bucket}`, resetsAt: entry.until })
    }
  }

  return candidates
}

function pruneRecentProbeStarts(starts: readonly number[], now: number): number[] {
  return starts.filter((ts) => ts <= now && ts > now - INACTIVE_CODEX_RESET_BUDGET_WINDOW_MS)
}

function planNextInactiveCodexReset(args: {
  now: number
  startedAt: number
  accounts: readonly InactiveCodexAccountInfo[]
  cache: ReadonlyMap<string, ProviderRateLimits>
  cooldowns: Readonly<Record<string, number>> | undefined
  attemptedWatermarks: ReadonlyMap<string, number>
  lastAttemptAt: ReadonlyMap<string, number>
  refusedAt: ReadonlyMap<string, number>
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
      cooldowns: cooldownsByAccount.get(account.id),
      startedAt
    })
    if (candidates.length === 0) {
      continue
    }
    const readingCheckedAt = reading?.status === 'ok' ? reading.updatedAt : 0
    const attemptCheckedAt = args.lastAttemptAt.get(account.id) ?? 0
    const checked = Math.max(readingCheckedAt, attemptCheckedAt)
    const accountFloor = checked > 0 && checked <= now ? checked + MIN_REFETCH_MS : 0
    const retryFloor = reading?.usageMetadata?.retryAtMs ?? 0
    const refused = args.refusedAt.get(account.id) ?? 0
    const refusedFloor = refused > 0 && refused <= now ? refused + STALE_THRESHOLD_MS : 0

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
        refusedFloor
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

/** Arms a single clamped timer to refresh inactive managed Codex accounts sequentially after a usage window resets. */
export class InactiveCodexResetScheduler {
  private timer: ReturnType<typeof setTimeout> | null = null
  private timerTargetAt: number | null = null
  private started = false
  private startedAt = 0
  private lastProbeFinishedAt = 0
  private recentProbeStarts: number[] = []
  private readonly attemptedWatermarks = new Map<string, number>()
  private readonly lastAttemptAt = new Map<string, number>()
  private cooldownsResolver: (() => Readonly<Record<string, number>> | undefined) | null = null
  private onAccountResetRefreshed:
    | ((accountId: string, reading: ProviderRateLimits) => void)
    | null = null

  constructor(
    private readonly deps: {
      gate: ProviderUsageGate
      inactiveCodex: InactiveCodexUsage
      isStopped: () => boolean
    }
  ) {}

  setCooldownsResolver(
    resolver: () => Readonly<Record<string, number>> | undefined,
    onAccountResetRefreshed?: (accountId: string, reading: ProviderRateLimits) => void
  ): void {
    this.cooldownsResolver = resolver
    this.onAccountResetRefreshed = onAccountResetRefreshed ?? null
    this.sync()
  }

  start(): void {
    this.started = true
    this.startedAt = Date.now()
    this.sync()
  }

  stop(): void {
    this.started = false
    this.clearTimer()
  }

  evictAccount(accountId: string): void {
    this.deleteAccountTracking(accountId)
    this.sync()
  }

  pruneAccounts(currentIds: ReadonlySet<string>): void {
    for (const accountId of this.lastAttemptAt.keys()) {
      if (!currentIds.has(accountId)) {
        this.lastAttemptAt.delete(accountId)
      }
    }
    const prefixCheck = (key: string): string => key.slice(0, key.indexOf('\0'))
    for (const key of this.attemptedWatermarks.keys()) {
      if (!currentIds.has(prefixCheck(key))) {
        this.attemptedWatermarks.delete(key)
      }
    }
  }

  noteAccountProbed(accountId: string, at: number): void {
    this.lastAttemptAt.set(accountId, at)
  }

  sync(): void {
    const { gate, inactiveCodex, isStopped } = this.deps
    if (
      !this.started ||
      isStopped() ||
      !gate.isEnabled('codex') ||
      isBackgroundRefreshSuspended()
    ) {
      this.clearTimer()
      return
    }
    const now = Date.now()
    const accounts = inactiveCodex.getAccounts()
    if (inactiveCodex.hasAccountsResolver()) {
      this.pruneAccounts(new Set(accounts.map((account) => account.id)))
    }
    const plan = planNextInactiveCodexReset({
      now,
      startedAt: this.startedAt,
      accounts,
      cache: inactiveCodex.cache,
      cooldowns: this.cooldownsResolver?.(),
      attemptedWatermarks: this.attemptedWatermarks,
      lastAttemptAt: this.lastAttemptAt,
      refusedAt: inactiveCodex.getRefusedAt(),
      lastProbeFinishedAt: this.lastProbeFinishedAt,
      recentProbeStarts: this.recentProbeStarts,
      busy: inactiveCodex.isBusy()
    })
    if (!Number.isFinite(plan.at) || !plan.accountId) {
      this.clearTimer()
      return
    }
    if (this.timer && this.timerTargetAt === plan.at) {
      return
    }
    this.clearTimer()
    this.timerTargetAt = plan.at
    const delay = Math.min(Math.max(0, plan.at - now), MAX_POLL_MS)
    this.timer = setTimeout(() => {
      this.timer = null
      this.timerTargetAt = null
      void this.runDueRefresh(plan.at)
    }, delay)
    this.timer.unref?.()
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
      this.timerTargetAt = null
    }
  }

  private deleteAccountTracking(accountId: string): void {
    this.lastAttemptAt.delete(accountId)
    const prefix = `${accountId}\0`
    for (const key of this.attemptedWatermarks.keys()) {
      if (key.startsWith(prefix)) {
        this.attemptedWatermarks.delete(key)
      }
    }
  }

  private async runDueRefresh(scheduledAt: number): Promise<void> {
    const { gate, inactiveCodex, isStopped } = this.deps
    if (
      !this.started ||
      isStopped() ||
      !gate.isEnabled('codex') ||
      isBackgroundRefreshSuspended()
    ) {
      return
    }
    const fireNow = Date.now()
    // Re-arm when woken early from a MAX_POLL_MS-clamped distant timeout.
    if (fireNow < scheduledAt) {
      this.sync()
      return
    }
    const accounts = inactiveCodex.getAccounts()
    const plan = planNextInactiveCodexReset({
      now: fireNow,
      startedAt: this.startedAt,
      accounts,
      cache: inactiveCodex.cache,
      cooldowns: this.cooldownsResolver?.(),
      attemptedWatermarks: this.attemptedWatermarks,
      lastAttemptAt: this.lastAttemptAt,
      refusedAt: inactiveCodex.getRefusedAt(),
      lastProbeFinishedAt: this.lastProbeFinishedAt,
      recentProbeStarts: this.recentProbeStarts,
      busy: inactiveCodex.isBusy()
    })
    if (!plan.accountId || !plan.candidates || plan.at > fireNow) {
      this.sync()
      return
    }
    const liveAccount = accounts.find((account) => account.id === plan.accountId)
    if (!liveAccount || liveAccount.signedOut) {
      this.sync()
      return
    }

    // Stamp watermarks for every already-elapsed reset window on this account before probing to prevent retry loops.
    for (const candidate of plan.candidates) {
      if (candidate.resetsAt <= fireNow) {
        const key = watermarkKey(liveAccount.id, candidate.windowKey)
        const prev = this.attemptedWatermarks.get(key)
        if (prev === undefined || candidate.resetsAt > prev) {
          this.attemptedWatermarks.set(key, candidate.resetsAt)
        }
      }
    }

    let probed = false
    try {
      const reading = await inactiveCodex.refreshAccountForReset(liveAccount, () => {
        const startedAt = Date.now()
        probed = true
        this.lastAttemptAt.set(liveAccount.id, startedAt)
        this.recentProbeStarts = [
          ...pruneRecentProbeStarts(this.recentProbeStarts, startedAt),
          startedAt
        ]
      })
      if (reading?.status === 'ok') {
        this.onAccountResetRefreshed?.(liveAccount.id, reading)
      }
    } finally {
      if (probed) {
        this.lastProbeFinishedAt = Date.now()
      }
      this.sync()
    }
  }
}
