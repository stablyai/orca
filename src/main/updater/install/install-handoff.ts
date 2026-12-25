import { releaseServeSupervisorPark } from '../lifecycle/serve-supervisor-install-park'
import { resumeWindowListAfterInstallerAbort } from '../lifecycle/updater-installer-session-release'
import { isMacInstallRequested, resetMacInstallState } from '../mac-install/updater-mac-install'
import {
  armUpdateInstallExitWatchdog,
  disarmUpdateInstallExitWatchdog
} from '../update-install-exit-watchdog'

/** How far a requested restart has got on its way to the native installer. */
export class InstallHandoff {
  requestTimer: ReturnType<typeof setTimeout> | null = null
  inProgress = false
  /** Guards the macOS `activate` handler from reopening the old version while ShipIt replaces the .app bundle. */
  quittingForUpdate = false
  // Only native-invoked failures can recover; pre-native errors must not clear quittingForUpdate.
  nativeInvoked = false
  macStagingTimer: ReturnType<typeof setTimeout> | null = null
  cancelRendererPreparation: (() => void) | null = null
  // Late errors after commit must not clear quittingForUpdate or dock activate could reopen mid-install.
  private installerOwnsExit = false

  get isAdmitted(): boolean {
    return this.requestTimer !== null || this.inProgress || isMacInstallRequested()
  }

  get isCommitted(): boolean {
    return this.installerOwnsExit
  }

  /** The native installer was asked but has not taken over, so a failure can still be undone. */
  get isRecoverable(): boolean {
    return this.inProgress && this.nativeInvoked && !this.installerOwnsExit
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
  }

  clearMacStagingTimer(): void {
    if (this.macStagingTimer) {
      clearTimeout(this.macStagingTimer)
      this.macStagingTimer = null
    }
  }
}
