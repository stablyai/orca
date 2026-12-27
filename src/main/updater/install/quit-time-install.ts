import type { TeamUpdateRules } from '../lifecycle/team-update-rules'
import type { UpdateStatusPublisher } from '../lifecycle/update-status-publisher'
import type { UpdaterSettings } from '../lifecycle/updater-settings'
import type { UpdateFeed } from '../releases/update-feed'

/** Whether a download installs when Orca quits normally, or waits for a restart someone asked for. */
export class QuitTimeInstall {
  private supported = false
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
      feed.loadedUpdater.autoInstallOnAppQuit = !required && !this.isMacStagingHeldForTeam
    }
  }

  acceptsDownload(version: string, obsolete: boolean): boolean {
    const { feed, teamRules } = this.updater
    // MacUpdater reads this flag after it emits update-downloaded, before handing the ZIP to Squirrel.
    if (feed.loadedUpdater && teamRules.defersMacStaging()) {
      this.isMacStagingHeldForTeam = true
      feed.loadedUpdater.autoInstallOnAppQuit = false
    }
    return !obsolete && !teamRules.hold(version)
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
        !this.isMacStagingDeferred() &&
        !teamRules.defersMacStaging() &&
        this.requiredDownloadVersion !== version &&
        !teamRules.requires(version) &&
        teamRules.allows(version)
    }
  }
}
