import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { isBackgroundRefreshSuspended } from '../../power/system-power-lifecycle'
import {
  extractRememberedOkResets,
  hasRememberedLoginChanged,
  INACTIVE_CODEX_RESET_MAX_PROBES_PER_WINDOW,
  INACTIVE_CODEX_SKIPPED_HOME_RETRY_MS,
  planNextInactiveCodexReset,
  pruneExpiredCodexAccountCooldowns,
  pruneRecentProbeStarts,
  shouldClearRememberedResets,
  watermarkKey,
  type RememberedOkResets,
  type ResetCandidate
} from './inactive-codex-reset-plan'
import type { InactiveCodexUsage } from './inactive-codex-usage'
import type { ProviderUsageGate } from './provider-usage-gate'
import { MAX_POLL_MS, type InactiveCodexAccountInfo } from './service-types'

export { INACTIVE_CODEX_RESET_MAX_PROBES_PER_WINDOW, pruneExpiredCodexAccountCooldowns }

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
  private readonly rememberedOkResets = new Map<string, RememberedOkResets>()
  private readonly skippedUntil = new Map<string, number>()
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
    for (const accountId of this.rememberedOkResets.keys()) {
      if (!currentIds.has(accountId)) {
        this.rememberedOkResets.delete(accountId)
      }
    }
    for (const accountId of this.skippedUntil.keys()) {
      if (!currentIds.has(accountId)) {
        this.skippedUntil.delete(accountId)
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
    this.skippedUntil.delete(accountId)
  }

  noteAccountReading(accountId: string, reading: ProviderRateLimits): void {
    const existing = this.rememberedOkResets.get(accountId)
    if (shouldClearRememberedResets(reading, existing)) {
      this.rememberedOkResets.delete(accountId)
      return
    }
    if (
      reading.status === 'ok' &&
      (!existing ||
        reading.updatedAt >= existing.updatedAt ||
        hasRememberedLoginChanged(existing, reading))
    ) {
      this.rememberedOkResets.set(accountId, extractRememberedOkResets(reading))
    }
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
    this.reconcileRememberedResets(accounts, inactiveCodex.cache)
    const plan = this.planNext(now, accounts)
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

  private planNext(now: number, accounts: readonly InactiveCodexAccountInfo[]) {
    const { inactiveCodex } = this.deps
    return planNextInactiveCodexReset({
      now,
      startedAt: this.startedAt,
      accounts,
      cache: inactiveCodex.cache,
      rememberedOkResets: this.rememberedOkResets,
      cooldowns: this.cooldownsResolver?.(),
      attemptedWatermarks: this.attemptedWatermarks,
      lastAttemptAt: this.lastAttemptAt,
      refusedAt: inactiveCodex.getRefusedAt(),
      skippedUntil: this.skippedUntil,
      lastProbeFinishedAt: this.lastProbeFinishedAt,
      recentProbeStarts: this.recentProbeStarts,
      busy: inactiveCodex.isBusy()
    })
  }

  private reconcileRememberedResets(
    accounts: readonly InactiveCodexAccountInfo[],
    cache: ReadonlyMap<string, ProviderRateLimits>
  ): void {
    for (const account of accounts) {
      if (account.signedOut) {
        this.rememberedOkResets.delete(account.id)
        continue
      }
      const reading = cache.get(account.id)
      if (reading) {
        this.noteAccountReading(account.id, reading)
      }
    }
  }

  private commitWatermarks(
    accountId: string,
    candidates: readonly ResetCandidate[],
    at: number
  ): void {
    for (const candidate of candidates) {
      if (candidate.resetsAt <= at) {
        const key = watermarkKey(accountId, candidate.windowKey)
        const prev = this.attemptedWatermarks.get(key)
        if (prev === undefined || candidate.resetsAt > prev) {
          this.attemptedWatermarks.set(key, candidate.resetsAt)
        }
      }
    }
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
    this.rememberedOkResets.delete(accountId)
    this.skippedUntil.delete(accountId)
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
    this.reconcileRememberedResets(accounts, inactiveCodex.cache)
    const plan = this.planNext(fireNow, accounts)
    if (!plan.accountId || !plan.candidates || plan.at > fireNow) {
      this.sync()
      return
    }
    const liveAccount = accounts.find((account) => account.id === plan.accountId)
    if (!liveAccount || liveAccount.signedOut) {
      this.sync()
      return
    }

    let probed = false
    try {
      const result = await inactiveCodex.refreshAccountForReset(liveAccount, () => {
        const startedAt = Date.now()
        probed = true
        this.recentProbeStarts = [
          ...pruneRecentProbeStarts(this.recentProbeStarts, startedAt),
          startedAt
        ]
      })
      if (result.status === 'completed' || result.status === 'failed') {
        this.skippedUntil.delete(liveAccount.id)
        this.lastAttemptAt.set(liveAccount.id, Date.now())
        this.commitWatermarks(liveAccount.id, plan.candidates, fireNow)
        if (result.status === 'completed') {
          this.onAccountResetRefreshed?.(liveAccount.id, result.reading)
        }
      } else if (result.status === 'skipped') {
        // Bound retries when resolveHome() skips (e.g. stopped WSL distro) without consuming the watermark.
        this.skippedUntil.set(liveAccount.id, Date.now() + INACTIVE_CODEX_SKIPPED_HOME_RETRY_MS)
      }
    } finally {
      if (probed) {
        this.lastProbeFinishedAt = Date.now()
      }
      this.sync()
    }
  }
}
