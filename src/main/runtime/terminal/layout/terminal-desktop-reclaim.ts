import { OrcaRuntimeWithMobileTookFloor } from './mobile-terminal-activity'

// Finite holds must exceed legacy 300ms debounce and cannot exceed one hour.
const MOBILE_AUTO_RESTORE_FIT_MIN_MS = 5_000

const MOBILE_AUTO_RESTORE_FIT_MAX_MS = 60 * 60 * 1000

export abstract class OrcaRuntimeWithReclaimTerminalForDesktop extends OrcaRuntimeWithMobileTookFloor {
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
  async reclaimTerminalForDesktop(ptyId: string): Promise<boolean> {
    const reclaim = this.terminalDrivers.beginDesktopReclaim(ptyId)
    try {
      const restored = await this.reclaimDesktopWhileCurrent(ptyId, reclaim.isCurrent)
      return restored && reclaim.isCurrent() && this.getMobileDisplayMode(ptyId) === 'desktop'
    } finally {
      reclaim.finish()
    }
  }

  private async reclaimDesktopWhileCurrent(
    ptyId: string,
    isCurrent: () => boolean
  ): Promise<boolean> {
    this.cancelPendingDriverMutations(ptyId)
    const savedBaseline = this.savedPhoneFitBaseline(ptyId)
    if (!savedBaseline && this.isMobileSubscriberActive(ptyId)) {
      this.holdMobileDisplayModeForDesktopRestore(ptyId)
      const restored = await this.applyMobileDisplayMode(ptyId)
      if (!isCurrent() || this.getMobileDisplayMode(ptyId) !== 'desktop') {
        return false
      }
      if (
        !restored &&
        this.mobileDisplayModes.get(ptyId) === 'desktop' &&
        !this.lastRendererSizes.has(ptyId)
      ) {
        this.setDriver(ptyId, { kind: 'desktop' })
        return false
      }
      this.releaseDesktopTakeBack(ptyId)
      if (this.remoteDesktopFloor.hasLayoutState(ptyId)) {
        await this.applyRemoteDesktopLayout(ptyId)
      }
      return isCurrent()
    }
    const heldOverride = this.terminalFitOverrides.get(ptyId)
    // The floor can apply the first layout after restart, using the saved baseline if no preview owns it.
    if (savedBaseline || (heldOverride && this.remoteDesktopFloor.hasLayoutState(ptyId))) {
      this.setDriver(ptyId, { kind: 'idle' })
      this.holdMobileDisplayModeForDesktopRestore(ptyId)
      const converged = await this.applyRemoteDesktopLayout(ptyId)
      if (!isCurrent() || this.getMobileDisplayMode(ptyId) !== 'desktop') {
        return false
      }
      if (!converged) {
        // Explicit take-back always clears the lock; resize convergence is
        // best-effort and the desktop renderer will retry on its next frame.
        this.releaseDesktopTakeBack(ptyId)
        // Mobile toggles from the observed grid. Keep Desktop size available for retry on either entry point.
        if (savedBaseline && this.savedPhoneFitBaseline(ptyId)) {
          this.notifyMobileModeChange(ptyId, 'phone')
        }
        return savedBaseline === undefined
      }
      this.setDriver(ptyId, { kind: 'desktop' })
      return true
    }
    if (heldOverride) {
      // Without subscribers, current PTY size may be phone-fit; prefer renderer measurement, then the held pre-fit baseline.
      const fallback = this.resolveDesktopRestoreTarget(ptyId)
      const renderer = this.lastRendererSizes.get(ptyId)
      const cols = renderer?.cols ?? heldOverride.previousCols ?? fallback.cols
      const rows = renderer?.rows ?? heldOverride.previousRows ?? fallback.rows
      // Why: set before the await so a resubscribe landing mid-resize reads 'desktop' and stays passive.
      this.holdMobileDisplayModeForDesktopRestore(ptyId)
      await this.enqueueLayout(ptyId, { kind: 'desktop', cols, rows })
      if (!isCurrent() || this.getMobileDisplayMode(ptyId) !== 'desktop') {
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
    }
  }

  // Explicit take-back clears both lock and held-fit banners now; a failed resize clears optimistically with desktop-fit 0x0 and refits next frame.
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
