import type { Store } from '../persistence/loading-store/store'
import { computePortableUiFingerprint, payloadSha256 } from './settings-sync-status-and-errors'
import type { SettingsSyncPayload } from '../../shared/settings-sync/settings-sync-types'

const STARTUP_SYNC_DELAY_MS = 3_000
const LOCAL_CHANGE_DEBOUNCE_MS = 3_000
const PERIODIC_SYNC_INTERVAL_MS = 15 * 60_000
const FOCUS_SYNC_MIN_INTERVAL_MS = 2 * 60_000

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
  readonly triggerSilentSync: () => void
}

export class SettingsSyncScheduler {
  private startupTimer: ReturnType<typeof setTimeout> | null = null
  private debounceTimer: ReturnType<typeof setTimeout> | null = null
  private periodicTimer: ReturnType<typeof setInterval> | null = null
  private unsubscribeStore: (() => void) | null = null
  private lastPortableUiFingerprint: string | null = null
  private lastFocusCheckAt = 0

  constructor(private readonly host: SettingsSyncSchedulerHost) {}

  start(): void {
    if (this.host.isDisposed()) {
      return
    }
    if (!this.unsubscribeStore) {
      this.unsubscribeStore = this.host.store.onStateWritten((dirtyDomains) => {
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
          this.host.triggerSilentSync()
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
    this.host.triggerSilentSync()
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
      this.host.triggerSilentSync()
    }, delayMs)
    this.debounceTimer.unref?.()
  }

  refreshTimers(): void {
    if (this.periodicTimer) {
      clearInterval(this.periodicTimer)
      this.periodicTimer = null
    }
    if (this.host.canAutoSync()) {
      this.periodicTimer = setInterval(() => {
        if (!this.host.isDisposed() && Date.now() >= this.host.getRateLimitUntil()) {
          this.host.triggerSilentSync()
        }
      }, PERIODIC_SYNC_INTERVAL_MS)
      this.periodicTimer.unref?.()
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
    if (this.periodicTimer) {
      clearInterval(this.periodicTimer)
      this.periodicTimer = null
    }
  }
}
