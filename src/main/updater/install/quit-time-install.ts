import { writeFile } from 'node:fs/promises'
import { getQuitInstallMarkerPath } from '#shared/remote-runtime/bootstrap/quit-install-marker'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import { isMacInstallerReady } from '../mac-install/updater-mac-install'
import type { TeamUpdateRules } from '../lifecycle/team-update-rules'
import type { UpdateStatusPublisher } from '../lifecycle/update-status-publisher'
import type { UpdaterSettings } from '../lifecycle/updater-settings'
import type { UpdateFeed } from '../releases/update-feed'

/** Whether a download installs when Orca quits normally, or waits for a restart someone asked for. */
export class QuitTimeInstall {
  private supported = false
  private hasAcceptedDownload = false
  private requiredDownloadVersion: string | undefined
  private isMacStagingHeldForTeam = false

  constructor(
    private readonly updater: {
      settings: UpdaterSettings
      feed: UpdateFeed
      status: UpdateStatusPublisher
      teamRules: TeamUpdateRules
    }
  ) {}

  get isSupported(): boolean {
    return this.supported
  }

  setSupported(supported: boolean): void {
    this.supported = supported
  }

  // These downloads reach Squirrel inside quitAndInstall, after the final policy check.
  isMacStagingDeferred(): boolean {
    return (
      process.platform === 'darwin' &&
      (this.isMacStagingHeldForTeam ||
        this.updater.settings.installMode === 'supervised-headless-serve')
    )
  }

  applyToOffer(required: boolean): void {
    const { feed, teamRules } = this.updater
    if (feed.loadedUpdater && this.supported) {
      this.isMacStagingHeldForTeam = teamRules.defersMacStaging()
      feed.loadedUpdater.autoInstallOnAppQuit =
        this.hasAcceptedDownload && !required && !this.isMacStagingHeldForTeam
    }
  }

  beginDownload(): void {
    // A replacement can clear the previous installer even if it never finishes.
    this.hasAcceptedDownload = false
    const updater = this.updater.feed.loadedUpdater
    if (updater) {
      updater.autoInstallOnAppQuit = false
    }
  }

  acceptsDownload(version: string, obsolete: boolean): boolean {
    const { feed, teamRules } = this.updater
    // Cache validation can finish after cancellation. MacUpdater reads this flag before staging.
    const accepted = !obsolete && !teamRules.hold(version)
    this.hasAcceptedDownload = accepted
    this.isMacStagingHeldForTeam ||= teamRules.defersMacStaging()
    if (feed.loadedUpdater) {
      feed.loadedUpdater.autoInstallOnAppQuit =
        accepted && this.supported && !this.isMacStagingHeldForTeam && !teamRules.requires(version)
    }
    return accepted
  }

  /** A required download restarts on the team's deadline, so quitting must not install it. */
  excludeRequiredDownload(version: string): void {
    this.requiredDownloadVersion = version
  }

  applyTeamPolicy(): void {
    const { feed, status, teamRules } = this.updater
    if (feed.loadedUpdater && this.supported) {
      const version = status.pendingInstallVersion()
      feed.loadedUpdater.autoInstallOnAppQuit =
        this.hasAcceptedDownload &&
        !this.isMacStagingDeferred() &&
        !teamRules.defersMacStaging() &&
        this.requiredDownloadVersion !== version &&
        !teamRules.requires(version) &&
        teamRules.allows(version)
    }
  }

  /** Tells `orca open` not to start Orca again under the installer that runs once this process exits. */
  async recordInstallOnQuit(): Promise<void> {
    const installsOnQuit =
      this.supported &&
      this.hasAcceptedDownload &&
      this.updater.feed.loadedUpdater?.autoInstallOnAppQuit === true
    // Squirrel installs what it staged, whatever electron-updater's flag says by now.
    if (!installsOnQuit && !isMacInstallerReady()) {
      return
    }
    try {
      await writeFile(getQuitInstallMarkerPath(getCanonicalUserDataPath()), String(process.pid))
    } catch (error) {
      console.warn('[updater] Could not record the install on quit:', error)
    }
  }
}
