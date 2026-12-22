import {
  nextRecoveryCheckAt,
  RECOVERY_PROVIDERS,
  type RecoveryProvider
} from './automatic-account-recovery-rules'
import { recoverPreferredHostAccount } from './automatic-account-recovery-execute'
import { refreshInactiveAccounts } from './automatic-account-recovery-candidates'
import {
  guardRecoveryObservations,
  RecoveryReadingGuard
} from './automatic-account-recovery-readings'
import type {
  AutomaticAccountRecoveryDeps,
  RecoveryRateLimits
} from './automatic-account-recovery-types'

const MAX_TIMER_MS = 2_147_483_647
const REFRESH_RETRY_DELAY_MS = 60_000
const MAX_REFRESH_RETRIES = 3
const WATCHED_SETTINGS = new Set([
  'accountCooldowns',
  'accountFallbackCooldowns',
  'providerAccountOrder',
  'pausedAccounts',
  'claudeManagedAccounts',
  'codexManagedAccounts'
])
const SELECTION_KEYS = new Set([
  'activeClaudeManagedAccountId',
  'activeClaudeManagedAccountIdsByRuntime',
  'activeCodexManagedAccountId',
  'activeCodexManagedAccountIdsByRuntime'
])
const CHECK_KEYS = new Set([
  'automaticAccountSwitching',
  'providerAccountOrder',
  'pausedAccounts',
  'claudeManagedAccounts',
  'codexManagedAccounts'
])

const defaultSetTimer = (run: () => void, delayMs: number) => {
  const timer = setTimeout(run, Math.min(MAX_TIMER_MS, Math.max(1, delayMs)))
  timer.unref?.()
  return { cancel: () => clearTimeout(timer) }
}

/** Returns new sessions to the highest preferred account once its usage has recovered. */
export class AutomaticAccountRecoveryCoordinator {
  private readonly deps: AutomaticAccountRecoveryDeps
  private readonly now: () => number
  private readonly setTimer: (run: () => void, delayMs: number) => { cancel: () => void }
  private readonly disposers: (() => void)[] = []
  private readonly inFlight = new Map<RecoveryProvider, Promise<void>>()
  private readonly pending = new Set<RecoveryProvider>()
  private readonly pendingForce = new Set<RecoveryProvider>()
  private timer: { cancel: () => void; dueAt: number } | null = null
  private checkTimer: { cancel: () => void } | null = null
  private unsubscribeUsage: (() => void) | undefined
  private detachRateLimits: (() => void) | undefined
  private boundRateLimits: RecoveryRateLimits | null = null
  private refreshRetryAt: number | null = null
  private refreshRetryAttempts = 0
  private disposed = false
  private rescheduling = false
  private needsReschedule = false

  constructor(deps: AutomaticAccountRecoveryDeps) {
    this.deps = deps.readingGuard ? deps : { ...deps, readingGuard: new RecoveryReadingGuard() }
    this.now = deps.now ?? Date.now
    this.setTimer = deps.setTimer ?? defaultSetTimer
    const offSettings = deps.onSettingsChanged?.((updates) => this.onSettingsChanged(updates))
    if (offSettings) {
      this.disposers.push(offSettings)
    }
    this.bindRateLimits()
    this.reschedule()
    this.scheduleCheck(50)
  }

  dispose(): void {
    this.disposed = true
    this.timer?.cancel()
    this.timer = null
    this.checkTimer?.cancel()
    this.checkTimer = null
    this.pending.clear()
    this.pendingForce.clear()
    this.unsubscribeUsage?.()
    this.detachRateLimits?.()
    this.disposers.splice(0).forEach((dispose) => dispose())
  }

  private bindRateLimits(): void {
    const source = this.deps.rateLimitsSource
    if (!source) {
      this.bindUsageRevision(this.deps.rateLimits())
      return
    }
    if (!this.detachRateLimits) {
      const bind = (service: RecoveryRateLimits | null) => this.bindUsageRevision(service)
      source.onRateLimits.add(bind)
      this.detachRateLimits = () => {
        source.onRateLimits.delete(bind)
        this.unsubscribeUsage?.()
        this.unsubscribeUsage = undefined
        this.boundRateLimits = null
        this.detachRateLimits = undefined
      }
    }
    this.bindUsageRevision(source.usageRateLimits())
  }

  private bindUsageRevision(service: RecoveryRateLimits | null): void {
    if (service === this.boundRateLimits) {
      return
    }
    this.unsubscribeUsage?.()
    this.boundRateLimits = service
    this.unsubscribeUsage = service?.onUsageRevision?.(() => this.onUsageRevision())
    if (service) {
      this.scheduleCheck(0)
    }
  }

  private onSettingsChanged(updates: Readonly<Record<string, unknown>>): void {
    if (this.disposed) {
      return
    }
    const keys = Object.keys(updates)
    if (keys.some((key) => SELECTION_KEYS.has(key) || WATCHED_SETTINGS.has(key))) {
      this.reschedule()
    }
    if (keys.some((key) => CHECK_KEYS.has(key))) {
      this.scheduleCheck(20)
    }
  }

  private onUsageRevision(): void {
    if (this.disposed) {
      return
    }
    this.scheduleCheck(0)
    this.reschedule()
  }

  private scheduleCheck(delayMs: number): void {
    if (this.disposed || this.checkTimer) {
      return
    }
    this.checkTimer = this.setTimer(() => {
      this.checkTimer = null
      this.bindRateLimits()
      if (this.disposed) {
        return
      }
      for (const provider of RECOVERY_PROVIDERS) {
        void this.triggerRecovery(provider, false)
      }
    }, delayMs)
  }

  private reschedule(): void {
    if (this.rescheduling) {
      this.needsReschedule = true
      return
    }
    this.rescheduling = true
    try {
      do {
        this.needsReschedule = false
        if (this.disposed) {
          this.timer?.cancel()
          this.timer = null
          return
        }
        const settings = this.deps.settings()
        const rateLimits = this.deps.rateLimits()
        const now = this.now()
        let next: number | null = null
        for (const provider of RECOVERY_PROVIDERS) {
          const due = nextRecoveryCheckAt(
            provider,
            settings,
            guardRecoveryObservations(
              provider,
              rateLimits?.cachedAccountUsage(provider, true),
              this.deps.readingGuard
            ),
            now
          )
          if (due !== null && (next === null || due < next)) {
            next = due
          }
        }
        if (this.refreshRetryAt !== null && (next === null || this.refreshRetryAt < next)) {
          next = this.refreshRetryAt
        }
        if (next === null) {
          this.timer?.cancel()
          this.timer = null
        } else if (!this.timer || this.timer.dueAt !== next) {
          this.timer?.cancel()
          const dueAt = next
          const { cancel } = this.setTimer(
            () => {
              if (this.timer?.dueAt === dueAt) {
                this.timer = null
              }
              if (this.refreshRetryAt === dueAt) {
                this.refreshRetryAt = null
              }
              void this.onTimerDue()
            },
            Math.max(1, dueAt - now)
          )
          this.timer = { dueAt, cancel }
        }
      } while (this.needsReschedule && !this.disposed)
    } finally {
      this.rescheduling = false
    }
  }

  private async onTimerDue(): Promise<void> {
    if (this.disposed) {
      return
    }
    let refreshFailed = false
    for (const provider of RECOVERY_PROVIDERS) {
      if (this.disposed) {
        return
      }
      if (!(await refreshInactiveAccounts(this.deps, provider, { force: true }))) {
        refreshFailed = true
      }
    }
    for (const provider of RECOVERY_PROVIDERS) {
      if (this.disposed) {
        return
      }
      await this.triggerRecovery(provider, true)
    }
    if (this.disposed) {
      return
    }
    if (refreshFailed && this.refreshRetryAt === null) {
      this.scheduleRefreshRetry()
    } else if (this.refreshRetryAt === null) {
      this.clearRefreshRetry()
    }
    this.reschedule()
  }

  private scheduleRefreshRetry(): void {
    if (this.refreshRetryAttempts >= MAX_REFRESH_RETRIES) {
      this.refreshRetryAt = null
      return
    }
    this.refreshRetryAttempts += 1
    this.refreshRetryAt = this.now() + REFRESH_RETRY_DELAY_MS
  }

  private clearRefreshRetry(): void {
    this.refreshRetryAt = null
    this.refreshRetryAttempts = 0
  }

  private noteBackgroundRefreshFailure(): void {
    if (this.disposed) {
      return
    }
    this.scheduleRefreshRetry()
    this.reschedule()
  }

  private triggerRecovery(provider: RecoveryProvider, forceRefresh = false): Promise<void> {
    if (this.disposed) {
      return Promise.resolve()
    }
    const active = this.inFlight.get(provider)
    if (active) {
      this.pending.add(provider)
      if (forceRefresh) {
        this.pendingForce.add(provider)
      }
      return active
    }
    const run = recoverPreferredHostAccount(this.deps, provider, {
      isCancelled: () => this.disposed,
      forceRefresh,
      noteRefreshFailure: () => this.noteBackgroundRefreshFailure()
    })
      .catch((error: unknown) =>
        console.warn('[accounts] automatic account recovery failed', { provider, error })
      )
      .finally(() => {
        this.inFlight.delete(provider)
        this.reschedule()
        if (!this.disposed && this.pending.delete(provider)) {
          const pendingForce = this.pendingForce.delete(provider)
          void this.triggerRecovery(provider, pendingForce)
        }
      })
    this.inFlight.set(provider, run)
    return run
  }
}
