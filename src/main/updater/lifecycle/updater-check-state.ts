import { writeMainThreadDiagnosticMarker } from '../../diagnostics/main-thread-churn-probe'
import { isWindowsSignatureCheckUnavailableFailure } from '../../../shared/updater/updater-windows-signature-check'
import { recordUpdaterLifecycle } from '../updater-lifecycle-diagnostics'
import { getRetainedLinuxPackageManualInstallStatus } from '../linux-package/linux-package-downloaded-status'
import type { UpdateCheckOptions, UpdateStatus } from '../../../shared/updater/update-status-types'
import type { UpdateCheckVariant } from './updater-types'
import { UpdaterStatus } from './updater-status'
import { prepareElectronUpdaterProxySession } from './electron-updater-proxy-session'
import type { UpdaterCodedMessage } from '../../../shared/updater/updater-failure-copy'
import { AUTO_UPDATE_CHECK_INTERVAL_MS, AUTO_UPDATE_RETRY_INTERVAL_MS } from './updater-state'

export abstract class UpdaterCheckState extends UpdaterStatus {
  protected getOptionsForUpdateCheckVariant(variant: UpdateCheckVariant): UpdateCheckOptions {
    switch (variant) {
      case 'perf':
        return { includePrerelease: true, includePerfPrerelease: true }
      case 'prerelease':
        return { includePrerelease: true }
      case 'default':
        return { includePrerelease: false }
    }
  }

  protected getUpdateCheckVariant(options?: UpdateCheckOptions): UpdateCheckVariant {
    const teamChannel = this.getTeamUpdatePolicy?.()?.updateChannel
    if (teamChannel) {
      return teamChannel === 'rc' ? 'prerelease' : 'default'
    }
    if (options?.includePerfPrerelease) {
      return 'perf'
    }
    if (options?.includePrerelease) {
      return 'prerelease'
    }
    // Persisted RC preference applies to routine checks; dev channels still require explicit tags.
    if (this.getReleaseChannelOverride?.() === 'rc') {
      return 'prerelease'
    }
    return 'default'
  }

  protected launchPendingUserInitiatedCheckAfterInFlight(options: UpdateCheckOptions): void {
    this.pendingUserInitiatedCheckAfterInFlight = null
    setTimeout(() => {
      // Wait one tick for electron-updater to clear its promise or the modifier check dedupes into the stable check.
      if (this.currentStatus.state === 'checking') {
        this.currentStatus = { state: 'idle' }
      }
      this.checkForUpdatesFromMenu(options)
    }, 0)
  }

  protected clearBackgroundCheckLaunchPending(): void {
    this.backgroundCheckLaunchPending = false
  }

  protected beginUpdateCheckAttempt(): number {
    const attemptId = this.checkAttempts.begin()
    // Timestamp attempts to correlate recurring retry-cadence warnings (#7576).
    writeMainThreadDiagnosticMarker('updater-check-attempt')
    return attemptId
  }

  protected async launchUpdateCheck(attemptId: number): Promise<unknown> {
    if (!this.checkAttempts.isActive(attemptId)) {
      return
    }
    prepareElectronUpdaterProxySession()
    this.checkAttempts.markLaunched(attemptId)
    return this.getAutoUpdater().checkForUpdates()
  }

  protected handleStalledUpdateCheck(): void {
    const wasUserInitiated = this.getSettledCheckUserInitiated()
    if (this.currentStatus.state === 'checking') {
      this.checkAttempts.finish()
      this.backgroundCheckLaunchPending = false
      this.backgroundCheckPromotedToUserInitiated = false
      this.userInitiatedCheck = false
      void this.sendCheckFailureStatus(
        'Update check timed out. Try again in a few minutes.',
        wasUserInitiated,
        'promise'
      )
      return
    }
    if (this.backgroundCheckLaunchPending) {
      this.checkAttempts.finish()
      this.backgroundCheckLaunchPending = false
      this.backgroundCheckPromotedToUserInitiated = false
      this.userInitiatedCheck = false
      this.scheduleAutomaticUpdateCheck(AUTO_UPDATE_RETRY_INTERVAL_MS)
    }
  }

  protected getSettledCheckUserInitiated(): boolean | undefined {
    return this.userInitiatedCheck || this.backgroundCheckPromotedToUserInitiated || undefined
  }

  protected consumeSilentCheckShortRetryReason(): boolean {
    if (this.publishingWindowLastGoodCheck !== null) {
      return true
    }
    return this.prereleaseFallback.consumeResult() !== null
  }

  protected completeSilentUpdateCheck(
    userInitiated: boolean | undefined,
    options?: { preserveAvailableUpdate?: boolean }
  ): boolean {
    const shouldRetrySoon = this.consumeSilentCheckShortRetryReason()
    if (!options?.preserveAvailableUpdate) {
      this.clearAvailableUpdateContext()
    }
    if (shouldRetrySoon) {
      // Last-good silent results remain release transitions; preserve the short publishing retry.
      this.scheduleAutomaticUpdateCheck(AUTO_UPDATE_RETRY_INTERVAL_MS)
      return true
    }
    this.recordCompletedUpdateCheck()
    if (!userInitiated) {
      this.scheduleAutomaticUpdateCheck(AUTO_UPDATE_CHECK_INTERVAL_MS)
    }
    return false
  }

  protected settleSilentUpdateCheck(attemptId: number, userInitiated: boolean | undefined): void {
    if (!this.checkAttempts.isActive(attemptId)) {
      return
    }
    if (this.checkAttempts.isAvailableEventPending(attemptId)) {
      return
    }
    if (this.currentStatus.state !== 'checking') {
      if (this.backgroundCheckLaunchPending) {
        this.checkAttempts.finish()
        this.clearBackgroundCheckLaunchPending()
        this.backgroundCheckPromotedToUserInitiated = false
        this.userInitiatedCheck = false
        const shouldRetrySoon = this.completeSilentUpdateCheck(userInitiated)
        if (this.nudgeCampaign.isAwaitingOutcome) {
          if (shouldRetrySoon) {
            this.nudgeCampaign.deferUntilRetry()
            return
          }
          this.sendSettledCheckStatus({ state: 'not-available', userInitiated })
        }
      }
      return
    }
    this.checkAttempts.finish()
    this.clearBackgroundCheckLaunchPending()
    this.backgroundCheckPromotedToUserInitiated = false
    this.userInitiatedCheck = false
    this.completeSilentUpdateCheck(userInitiated)
    this.sendSettledCheckStatus({ state: 'not-available', userInitiated })
  }

  protected handleSettledUpdateCheckPromise(attemptId: number): void {
    this.checkAttempts.settleAfterGrace(attemptId, () =>
      this.settleSilentUpdateCheck(attemptId, this.getSettledCheckUserInitiated())
    )
  }

  protected shouldHandleUpdaterErrorEvent(): boolean {
    if (this.checkAttempts.activeEventId !== null) {
      return true
    }
    // After check settlement, global errors belong only to active download/install flows.
    return (
      this.downloadInFlight ||
      this.currentStatus.state === 'downloading' ||
      this.currentStatus.state === 'downloaded'
    )
  }

  protected sendErrorStatus(failure: string | UpdaterCodedMessage, userInitiated?: boolean): void {
    const coded = typeof failure === 'string' ? { message: failure } : failure
    const { message } = coded
    if (
      this.currentStatus.state === 'error' &&
      this.currentStatus.message === message &&
      this.currentStatus.userInitiated === userInitiated
    ) {
      return
    }
    // Measure AV/EDR-blocked signature checks before changing updater policy.
    if (isWindowsSignatureCheckUnavailableFailure(message)) {
      recordUpdaterLifecycle('windows_signature_check_blocked', undefined, {
        level: 'warn',
        message: 'Windows update signature check could not run'
      })
    }
    this.sendStatus({
      state: 'error',
      ...coded,
      userInitiated,
      ...(this.currentStatus.state === 'downloading' ? { failurePhase: 'download' } : {})
    })
  }

  /** Retain the distro-package manual-install card when settling a check; ordinary status would erase it. */
  protected sendSettledCheckStatus(status: UpdateStatus): void {
    const retainedStatus = getRetainedLinuxPackageManualInstallStatus()
    if (retainedStatus) {
      this.sendStatus(retainedStatus)
    } else if (status.state === 'error') {
      const { message, messageCode, messageParams } = status
      this.sendErrorStatus(
        {
          message,
          ...(messageCode === undefined ? {} : { messageCode }),
          ...(messageParams === undefined ? {} : { messageParams })
        },
        status.userInitiated
      )
    } else {
      this.sendStatus(status)
    }
  }

  protected abstract recordCompletedUpdateCheck(): void
  protected abstract sendCheckFailureStatus(
    message: string,
    userInitiated?: boolean,
    source?: 'event' | 'promise' | 'fallback-promise',
    sourceError?: unknown
  ): Promise<void>
  protected abstract scheduleAutomaticUpdateCheck(delayMs: number): void
}
