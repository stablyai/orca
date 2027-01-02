import { updateInstallAborted } from '../updater-service-slot'
import { releaseServeSupervisorPark } from '../lifecycle/serve-supervisor-install-park'
import { resumeWindowListAfterInstallerAbort } from '../lifecycle/updater-installer-session-release'
import {
  MAC_DEFERRED_STAGING_TIMEOUT_MS,
  QUIT_AND_INSTALL_DELAY_MS,
  type UpdateInstallTrigger
} from '../lifecycle/updater-state'
import { isMacInstallRequested, resetMacInstallState } from '../mac-install/updater-mac-install'
import {
  armUpdateInstallExitWatchdog,
  disarmUpdateInstallExitWatchdog
} from '../update-install-exit-watchdog'

/** How far a requested restart has got on its way to the native installer. */
export class InstallHandoff {
  private requestTimer: ReturnType<typeof setTimeout> | null = null
  private requestedTrigger: UpdateInstallTrigger | null = null
  private inProgress = false
  private quittingForUpdate = false
  // Only native-invoked failures can recover; pre-native errors must not clear quittingForUpdate.
  private nativeInvoked = false
  private macStagingTimer: ReturnType<typeof setTimeout> | null = null
  private cancelRendererPreparation: (() => void) | null = null
  // Late errors after commit must not clear quittingForUpdate or dock activate could reopen mid-install.
  private installerOwnsExit = false

  /** A restart is waiting to start or already running. */
  get isRequested(): boolean {
    return this.requestTimer !== null || this.inProgress
  }

  get isAdmitted(): boolean {
    return this.isRequested || isMacInstallRequested()
  }

  get isInProgress(): boolean {
    return this.inProgress
  }

  /** Guards the macOS `activate` handler from reopening the old version while ShipIt replaces the .app bundle. */
  get isQuittingForUpdate(): boolean {
    return this.quittingForUpdate
  }

  get isNativeInvoked(): boolean {
    return this.nativeInvoked
  }

  get isCommitted(): boolean {
    return this.installerOwnsExit
  }

  /** The native installer was asked but has not taken over, so a failure can still be undone. */
  get isRecoverable(): boolean {
    return this.inProgress && this.nativeInvoked && !this.installerOwnsExit
  }

  /** Starts the restart one tick later, so the renderer can flush state before windows close. */
  request(start: () => void, trigger?: UpdateInstallTrigger): void {
    this.requestedTrigger = trigger ?? null
    this.requestTimer = setTimeout(start, QUIT_AND_INSTALL_DELAY_MS)
  }

  clearRequestTimer(): void {
    if (this.requestTimer) {
      clearTimeout(this.requestTimer)
      this.requestTimer = null
    }
    this.requestedTrigger = null
  }

  /** Drops a queued restart before native installation begins, only if it matches `trigger`. */
  cancelPendingRequest(trigger: UpdateInstallTrigger): boolean {
    if (this.inProgress || this.requestTimer === null || this.requestedTrigger !== trigger) {
      return false
    }
    this.clearRequestTimer()
    this.reset()
    return true
  }

  /** Drops a request whose install never began. */
  abandonRequest(): void {
    this.requestTimer = null
    this.requestedTrigger = null
    this.reset()
  }

  begin(): void {
    this.inProgress = true
    // Block activate before any work so the old bundle cannot reopen during ShipIt replacement.
    this.quittingForUpdate = true
  }

  /** Keeps the way to undo the renderer's preparation, for a rollback. */
  holdRendererPreparation(cancel: (() => void) | null): void {
    this.cancelRendererPreparation = cancel
  }

  markNativeInvoked(): void {
    this.nativeInvoked = true
  }

  awaitMacStaging(onSlow: () => void): void {
    this.macStagingTimer = setTimeout(() => {
      this.macStagingTimer = null
      onSlow()
    }, MAC_DEFERRED_STAGING_TIMEOUT_MS)
  }

  commit(): void {
    if (!this.inProgress || this.installerOwnsExit) {
      return
    }
    this.installerOwnsExit = true
    // After commit, wedged shutdown strands the installer waiting for this process (#4438); arm an exit watchdog.
    armUpdateInstallExitWatchdog()
  }

  reset(): void {
    this.cancelRendererPreparation?.()
    this.cancelRendererPreparation = null
    this.inProgress = false
    this.quittingForUpdate = false
    this.installerOwnsExit = false
    this.nativeInvoked = false
    this.clearMacStagingTimer()
    disarmUpdateInstallExitWatchdog()
    resetMacInstallState()
    resumeWindowListAfterInstallerAbort()
    void releaseServeSupervisorPark()
    updateInstallAborted.notify()
  }

  clearMacStagingTimer(): void {
    if (this.macStagingTimer) {
      clearTimeout(this.macStagingTimer)
      this.macStagingTimer = null
    }
  }
}
