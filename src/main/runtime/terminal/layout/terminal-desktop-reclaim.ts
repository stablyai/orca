import { OrcaRuntimeWithMobileTookFloor } from './mobile-terminal-activity'

// Finite holds must exceed legacy 300ms debounce and cannot exceed one hour.
const MOBILE_AUTO_RESTORE_FIT_MIN_MS = 5_000

const MOBILE_AUTO_RESTORE_FIT_MAX_MS = 60 * 60 * 1000

export abstract class OrcaRuntimeWithReclaimTerminalForDesktop extends OrcaRuntimeWithMobileTookFloor {
  private readonly desktopRestores = new Map<
    string,
    { choice: symbol | undefined; isCurrent: () => boolean; promise: Promise<boolean> }
  >()

  abstract isMobileSubscriberActive(ptyId: string): boolean
  protected abstract holdMobileDisplayModeForDesktopRestore(ptyId: string): void
  protected abstract notifyMobileModeChange(
    ptyId: string,
    displayMode: 'desktop' | 'auto' | 'phone'
  ): void
  protected abstract notePaneGrid(ptyId: string, cols: number, rows: number): void

  constructor(...args: ConstructorParameters<typeof OrcaRuntimeWithMobileTookFloor>) {
    super(...args)
    this.store?.onSettingsChanged?.((updates) => {
      if (updates.mobileAutoRestoreFitMs !== undefined) {
        this.syncPhoneFitPreference()
      }
    })
  }

  // Success reflects live layout, not durability. An abrupt stop before the pane save can lose the release.
  // Hold desktop mode across passive phone resubscribes; explicit mobile open or input reclaims it (#28487, #58757).
  reclaimTerminalForDesktop(ptyId: string): Promise<boolean> {
    const pending = this.desktopRestores.get(ptyId)
    if (pending?.isCurrent() && pending.choice === this.mobileDisplayModeChoices.get(ptyId)) {
      return pending.promise
    }
    const reclaim = this.terminalDrivers.beginDesktopReclaim(ptyId)
    const isCurrent = () => reclaim.isCurrent() && this.getMobileDisplayMode(ptyId) === 'desktop'
    const restore = this.reclaimDesktopWhileCurrent(ptyId, isCurrent)
    const entry = {
      choice: this.mobileDisplayModeChoices.get(ptyId),
      isCurrent,
      promise: restore
        .then((restored) => restored && isCurrent())
        .finally(() => {
          reclaim.finish()
          if (this.desktopRestores.get(ptyId) === entry) {
            this.desktopRestores.delete(ptyId)
          }
        })
    }
    this.desktopRestores.set(ptyId, entry)
    return entry.promise
  }

  private async reclaimDesktopWhileCurrent(
    ptyId: string,
    isCurrent: () => boolean
  ): Promise<boolean> {
    this.cancelPendingDriverMutations(ptyId)
    const savedBaseline = this.savedPhoneFitBaseline(ptyId)
    const heldOverride = this.terminalFitOverrides.get(ptyId)
    if (savedBaseline || heldOverride || this.isMobileSubscriberActive(ptyId)) {
      this.holdMobileDisplayModeForDesktopRestore(ptyId)
      const previousLayout = this.layouts.get(ptyId)
      const fitted = [...(this.mobileSubscribers.get(ptyId)?.values() ?? [])].filter(
        (sub) => sub.wasResizedToPhone
      )
      for (const sub of fitted) {
        sub.wasResizedToPhone = false
      }
      let restored: boolean
      if (savedBaseline || this.remoteDesktopFloor.hasLayoutState(ptyId)) {
        this.setDriver(ptyId, { kind: 'idle' })
        restored = await this.applyRemoteDesktopLayout(ptyId)
      } else {
        const target = this.resolveDesktopRestoreTarget(ptyId)
        const releaseFreshLayout = this.freshSubscribeGuard.acquire(ptyId)
        try {
          restored = (await this.enqueueLayout(ptyId, { kind: 'desktop', ...target })).ok
        } finally {
          releaseFreshLayout()
        }
      }
      const layout = this.layouts.get(ptyId)
      if (!restored && layout?.kind === 'phone' && layout === previousLayout) {
        for (const sub of fitted) {
          sub.wasResizedToPhone = true
        }
      }
      if (!isCurrent()) {
        return false
      }
      if (layout?.kind === 'phone' && layout !== previousLayout) {
        return false
      }
      if (!restored) {
        this.setDriver(ptyId, { kind: 'desktop' })
        if (savedBaseline && this.savedPhoneFitBaseline(ptyId)) {
          this.notifyMobileModeChange(ptyId, 'phone')
        }
        return false
      }
      this.releaseDesktopTakeBack(ptyId)
      return true
    }
    // A mobile driver without subscribers or override is a stale lock; release without resizing.
    if (this.getDriver(ptyId).kind === 'mobile') {
      this.releaseDesktopTakeBack(ptyId)
      this.holdMobileDisplayModeForDesktopRestore(ptyId)
      return true
    }
    return false
  }

  // Reclaim/teardown revoke delayed mobile mutations and soft-leave input-floor admission.
  protected cancelPendingDriverMutations(ptyId: string): void {
    const pendingRestore = this.pendingRestoreTimers.get(ptyId)
    if (pendingRestore) {
      clearTimeout(pendingRestore.timer)
      this.pendingRestoreTimers.delete(ptyId)
    }
    const pendingSoft = this.pendingSoftLeavers.get(ptyId)
    if (pendingSoft) {
      clearTimeout(pendingSoft.timer)
      this.pendingSoftLeavers.delete(ptyId)
      pendingSoft.reportFocusLost?.()
    }
  }

  // Successful take-back clears the input lock and any remaining held-fit banner.
  protected releaseDesktopTakeBack(ptyId: string): void {
    this.setDriver(ptyId, { kind: 'desktop' })
    if (this.terminalFitOverrides.has(ptyId)) {
      this.terminalFitOverrides.delete(ptyId)
      if (this.isOwnerPtyId(ptyId)) {
        this.notifier?.terminalFitOverrideChanged(ptyId, 'desktop-fit', 0, 0)
      }
      this.notifyFitOverrideListeners(ptyId, 'desktop-fit', 0, 0)
    }
  }

  // Null holds indefinitely; clamp finite persisted values to useful bounds (docs/mobile-fit-hold.md).
  protected getAutoRestoreFitMs(): number | null {
    const raw = this.store?.getSettings().mobileAutoRestoreFitMs ?? null
    if (raw == null) {
      return null
    }
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      return null
    }
    return Math.min(Math.max(raw, MOBILE_AUTO_RESTORE_FIT_MIN_MS), MOBILE_AUTO_RESTORE_FIT_MAX_MS)
  }

  // Switching to indefinite hold cancels pending restores for every PTY.
  cancelAllPendingFitRestoreTimers(): void {
    for (const [, entry] of this.pendingRestoreTimers) {
      clearTimeout(entry.timer)
    }
    this.pendingRestoreTimers.clear()
  }

  // Expose the same clamped persisted preference to mobile and desktop callers.
  getMobileAutoRestoreFitMs(): number | null {
    return this.getAutoRestoreFitMs()
  }

  private syncPhoneFitPreference(): void {
    if (this.getAutoRestoreFitMs() == null) {
      this.cancelAllPendingFitRestoreTimers()
    }
    // Changing the hold policy can add or remove the saved baseline without a resize.
    for (const [ptyId, held] of this.terminalFitOverrides) {
      this.notePaneGrid(ptyId, held.cols, held.rows)
    }
  }

  // Indefinite mode cancels pending timers; finite changes apply only to the next unsubscribe, avoiding surprise restores of already-held terminals.
  setMobileAutoRestoreFitMs(ms: number | null): number | null {
    if (!this.store?.updateSettings) {
      return this.getAutoRestoreFitMs()
    }
    let normalized: number | null
    if (ms == null) {
      normalized = null
    } else if (typeof ms !== 'number' || !Number.isFinite(ms)) {
      normalized = null
    } else {
      normalized = Math.min(
        Math.max(ms, MOBILE_AUTO_RESTORE_FIT_MIN_MS),
        MOBILE_AUTO_RESTORE_FIT_MAX_MS
      )
    }
    this.store.updateSettings({ mobileAutoRestoreFitMs: normalized }, { notifyListeners: true })
    if (!this.store.onSettingsChanged) {
      this.syncPhoneFitPreference()
    }
    return normalized
  }
}
