import type { Store } from '../persistence/loading-store/store'
import { computePortableUiFingerprint, payloadSha256 } from './settings-sync-status-and-errors'
import type { SettingsSyncPayload } from '../../shared/settings-sync/settings-sync-types'

const STARTUP_SYNC_DELAY_MS = 3_000
const LOCAL_CHANGE_DEBOUNCE_MS = 3_000
const FOCUS_SYNC_MIN_INTERVAL_MS = 2 * 60_000
const CIRCUIT_BREAKER_WINDOW_MS = 5 * 60_000
const CIRCUIT_BREAKER_MAX_AUTO_SYNCS = 40

export type SettingsSyncSchedulerHost = {
  readonly store: Pick<Store, 'getUI' | 'onStateWritten'>
  readonly isDisposed: () => boolean
  readonly isLoaded: () => boolean
  readonly isApplyingRemote: () => boolean
  readonly isEnabled: () => boolean
  readonly canAutoSync: () => boolean
  readonly getRateLimitUntil: () => number
  readonly getLastSyncedHash: () => string | null
  readonly extractLocalPayload: () => SettingsSyncPayload
  readonly ensureLoaded: () => Promise<void>
  readonly triggerSilentSync: () => Promise<unknown>
  readonly waitForInFlight?: () => Promise<void>
  readonly probeCloudOnStartup?: () => Promise<void>
}

export class SettingsSyncScheduler {
  private startupTimer: ReturnType<typeof setTimeout> | null = null
  private debounceTimer: ReturnType<typeof setTimeout> | null = null
  private rateLimitTimer: ReturnType<typeof setTimeout> | null = null
  private budgetWakeTimer: ReturnType<typeof setTimeout> | null = null
  private unsubscribeStore: (() => void) | null = null
  private lastPortableUiFingerprint: string | null = null
  private lastFocusCheckAt = 0
  private localChangeGeneration = 0
  private autoSyncTimestamps: number[] = []

  constructor(private readonly host: SettingsSyncSchedulerHost) {}

  getLocalChangeGeneration(): number {
    return this.localChangeGeneration
  }

  bumpLocalChangeGeneration(): void {
    this.localChangeGeneration += 1
  }

  hasPendingLocalPush(): boolean {
    return this.debounceTimer !== null
  }

  private allowAutoSyncByBudget(): boolean {
    const now = Date.now()
    const cutoff = now - CIRCUIT_BREAKER_WINDOW_MS
    this.autoSyncTimestamps = this.autoSyncTimestamps.filter((ts) => ts >= cutoff)
    if (this.autoSyncTimestamps.length >= CIRCUIT_BREAKER_MAX_AUTO_SYNCS) {
      this.scheduleBudgetWake(this.autoSyncTimestamps[0]! + CIRCUIT_BREAKER_WINDOW_MS - now)
      return false
    }
    this.autoSyncTimestamps.push(now)
    return true
  }

  private scheduleBudgetWake(delayMs: number): void {
    if (this.budgetWakeTimer || !this.host.canAutoSync()) {
      return
    }
    this.budgetWakeTimer = setTimeout(
      () => {
        this.budgetWakeTimer = null
        if (this.host.canAutoSync()) {
          this.fireAutoSync()
        }
      },
      Math.max(1_000, delayMs + 250)
    )
    this.budgetWakeTimer.unref?.()
  }

  private fireAutoSync(): void {
    if (!this.host.canAutoSync() || Date.now() < this.host.getRateLimitUntil()) {
      this.scheduleRateLimitWake()
      return
    }
    if (!this.allowAutoSyncByBudget()) {
      return
    }
    void this.host.triggerSilentSync()
  }

  scheduleRateLimitWake(): void {
    if (this.rateLimitTimer) {
      clearTimeout(this.rateLimitTimer)
      this.rateLimitTimer = null
    }
    const remainingMs = this.host.getRateLimitUntil() - Date.now()
    if (remainingMs <= 0 || !this.host.canAutoSync()) {
      return
    }
    this.rateLimitTimer = setTimeout(() => {
      this.rateLimitTimer = null
      if (this.host.canAutoSync()) {
        this.fireAutoSync()
      }
    }, remainingMs + 250)
    this.rateLimitTimer.unref?.()
  }

  start(): void {
    if (this.host.isDisposed()) {
      return
    }
    if (!this.unsubscribeStore) {
      this.unsubscribeStore = this.host.store.onStateWritten((dirtyDomains) => {
        if (!this.host.isApplyingRemote()) {
          this.localChangeGeneration += 1
        }
        if (this.host.isApplyingRemote() || !this.host.isEnabled()) {
          return
        }
        if (dirtyDomains !== undefined) {
          const hasSettings = dirtyDomains.includes('settings')
          const hasUi = dirtyDomains.includes('ui')
          if (!hasSettings && !hasUi) {
            return
          }
          if (!hasSettings && hasUi) {
            const uiFp = computePortableUiFingerprint(this.host.store)
            if (uiFp === this.lastPortableUiFingerprint) {
              return
            }
            this.lastPortableUiFingerprint = uiFp
          }
        }
        this.scheduleLocalPush()
      })
    }
    this.startupTimer = setTimeout(() => {
      this.startupTimer = null
      if (this.host.isDisposed()) {
        return
      }
      void this.host.ensureLoaded().then(() => {
        if (this.host.isDisposed()) {
          return
        }
        this.refreshTimers()
        if (this.host.canAutoSync()) {
          this.fireAutoSync()
        } else {
          void this.host.probeCloudOnStartup?.()
        }
      })
    }, STARTUP_SYNC_DELAY_MS)
    this.startupTimer.unref?.()
  }

  dispose(): void {
    this.clearTimers()
    this.unsubscribeStore?.()
    this.unsubscribeStore = null
  }

  refreshUiFingerprint(): void {
    this.lastPortableUiFingerprint = computePortableUiFingerprint(this.host.store)
  }

  notifyWindowFocused(): void {
    if (!this.host.isLoaded() || !this.host.canAutoSync()) {
      return
    }
    const now = Date.now()
    if (
      now - this.lastFocusCheckAt < FOCUS_SYNC_MIN_INTERVAL_MS ||
      now < this.host.getRateLimitUntil()
    ) {
      return
    }
    this.lastFocusCheckAt = now
    this.fireAutoSync()
  }

  scheduleLocalPush(): void {
    if (!this.host.canAutoSync()) {
      return
    }
    const delayMs = Math.max(LOCAL_CHANGE_DEBOUNCE_MS, this.host.getRateLimitUntil() - Date.now())
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null
      if (!this.host.canAutoSync()) {
        return
      }
      if (payloadSha256(this.host.extractLocalPayload()) === this.host.getLastSyncedHash()) {
        return
      }
      this.fireAutoSync()
    }, delayMs)
    this.debounceTimer.unref?.()
  }

  async flushBeforeQuit(timeoutMs = 1_500): Promise<void> {
    let work: Promise<unknown> | null = null
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
      if (
        this.host.canAutoSync() &&
        Date.now() >= this.host.getRateLimitUntil() &&
        payloadSha256(this.host.extractLocalPayload()) !== this.host.getLastSyncedHash() &&
        this.allowAutoSyncByBudget()
      ) {
        work = this.host.triggerSilentSync().catch(() => undefined)
      }
    }
    const drain = work ?? this.host.waitForInFlight?.()
    if (!drain) {
      return
    }
    await Promise.race([
      drain.catch(() => undefined),
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, timeoutMs)
        timer.unref?.()
      })
    ])
  }

  refreshTimers(): void {
    if (this.host.canAutoSync()) {
      this.scheduleRateLimitWake()
    }
  }

  clearTimers(): void {
    if (this.startupTimer) {
      clearTimeout(this.startupTimer)
      this.startupTimer = null
    }
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
    if (this.rateLimitTimer) {
      clearTimeout(this.rateLimitTimer)
      this.rateLimitTimer = null
    }
    if (this.budgetWakeTimer) {
      clearTimeout(this.budgetWakeTimer)
      this.budgetWakeTimer = null
    }
  }
}
