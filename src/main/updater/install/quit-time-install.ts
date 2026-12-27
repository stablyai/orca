import type { TeamUpdateRules } from '../lifecycle/team-update-rules'
import type { UpdateStatusPublisher } from '../lifecycle/update-status-publisher'
import type { UpdaterSettings } from '../lifecycle/updater-settings'
import type { UpdateFeed } from '../releases/update-feed'

/** Whether a download installs when Orca quits normally, or waits for a restart someone asked for. */
export class QuitTimeInstall {
  private supported = false
  private rejectedInstaller = false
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
        !this.rejectedInstaller && !required && !this.isMacStagingHeldForTeam
    }
  }

  acceptsDownload(version: string, obsolete: boolean): boolean {
    const { feed, teamRules } = this.updater
    // Cache validation can finish after cancellation. MacUpdater reads this flag before staging.
    this.rejectedInstaller = obsolete || teamRules.hold(version)
    this.isMacStagingHeldForTeam ||= teamRules.defersMacStaging()
    if (feed.loadedUpdater) {
      feed.loadedUpdater.autoInstallOnAppQuit =
        !this.rejectedInstaller &&
        this.supported &&
        !this.isMacStagingHeldForTeam &&
        !teamRules.requires(version)
    }
    return !this.rejectedInstaller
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
        !this.rejectedInstaller &&
        !this.isMacStagingDeferred() &&
        !teamRules.defersMacStaging() &&
        this.requiredDownloadVersion !== version &&
        !teamRules.requires(version) &&
        teamRules.allows(version)
    }
  }
}
