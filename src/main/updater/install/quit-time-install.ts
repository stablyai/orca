import { writeFile } from 'node:fs/promises'
import { getQuitInstallMarkerPath } from '#shared/remote-runtime/bootstrap/quit-install-marker'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import { isMacInstallerReady } from '../mac-install/updater-mac-install'
import type { TeamUpdateRules } from '../lifecycle/team-update-rules'
import type { UpdateStatusPublisher } from '../lifecycle/update-status-publisher'
import type { UpdaterSettings } from '../lifecycle/updater-settings'
import { recordUpdaterOutcome } from '../lifecycle/updater-state'
import type { UpdateFeed } from '../releases/update-feed'

/** Whether a download installs when Orca quits normally, or waits for a restart someone asked for. */
export class QuitTimeInstall {
  private supported = false
  private hasFinishedDownload = false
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

  // The NSIS installer removes Orca.exe and the CLI for 10-30s, so only an explicit restart may run it.
  private get waitsForRestart(): boolean {
    return process.platform === 'win32'
  }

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
        !this.waitsForRestart && !required && !this.isMacStagingHeldForTeam
    }
  }

  acceptsDownload(version: string, obsolete: boolean): boolean {
    const { feed, teamRules } = this.updater
    // electron-updater installs its last finished download on quit, even one Orca turns down here.
    this.hasFinishedDownload = true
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
        !this.waitsForRestart &&
        !this.isMacStagingDeferred() &&
        !teamRules.defersMacStaging() &&
        this.requiredDownloadVersion !== version &&
        !teamRules.requires(version) &&
        teamRules.allows(version)
    }
  }

  prepareForQuit(): void {
    this.applyTeamPolicy()
    if (this.waitsForRestart && this.hasFinishedDownload) {
      // Otherwise the next launch could wait hours for its check before offering this download again.
      this.updater.settings.clearLastCheckAt()
    }
  }

  /** Tells `orca open` not to start Orca again under the installer that runs once this process exits. */
  async recordInstallOnQuit(): Promise<void> {
    if (this.waitsForRestart) {
      if (this.supported && this.updater.status.current.state === 'downloaded') {
        recordUpdaterOutcome({
          stage: 'install',
          trigger: 'quit',
          result: 'deferred',
          reason: 'restart_required'
        })
      }
      return
    }
    const installsOnQuit =
      this.supported &&
      this.hasFinishedDownload &&
      this.updater.feed.loadedUpdater?.autoInstallOnAppQuit === true
    // Squirrel installs what it staged, whatever electron-updater's flag says by now.
    if (!installsOnQuit && !isMacInstallerReady()) {
      return
    }
    recordUpdaterOutcome({ stage: 'install', trigger: 'quit', result: 'handoff', reason: 'none' })
    try {
      await writeFile(getQuitInstallMarkerPath(getCanonicalUserDataPath()), String(process.pid))
    } catch (error) {
      console.warn('[updater] Could not record the install on quit:', error)
    }
  }
}
