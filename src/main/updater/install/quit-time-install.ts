import { access, constants, writeFile } from 'node:fs/promises'
import { win32 } from 'node:path'
import { getQuitInstallMarkerPath } from '#shared/remote-runtime/bootstrap/quit-install-marker'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import { isMacInstallerReady } from '../mac-install/updater-mac-install'
import type { TeamUpdateRules } from '../lifecycle/team-update-rules'
import type { UpdateStatusPublisher } from '../lifecycle/update-status-publisher'
import type { UpdaterSettings } from '../lifecycle/updater-settings'
import { recordUpdaterOutcome } from '../lifecycle/updater-state'
import type { UpdateFeed } from '../releases/update-feed'

async function probeDirectoryWritable(directory: string): Promise<boolean> {
  try {
    await access(directory, constants.W_OK)
    return true
  } catch {
    return false
  }
}

/** Whether a download installs when Orca quits normally, or waits for a restart someone asked for. */
export class QuitTimeInstall {
  private supported = false
  private installDirWritable: boolean
  private hasFinishedDownload = false
  private requiredDownloadVersion: string | undefined
  private isMacStagingHeldForTeam = false
  private readonly platform: NodeJS.Platform
  private readonly execPath: string
  private readonly checkDirWritable: (directory: string) => Promise<boolean>

  constructor(
    private readonly updater: {
      settings: UpdaterSettings
      feed: UpdateFeed
      status: UpdateStatusPublisher
      teamRules: TeamUpdateRules
      platform?: NodeJS.Platform
      execPath?: string
      checkDirWritable?: (directory: string) => Promise<boolean>
    }
  ) {
    this.platform = updater.platform ?? process.platform
    this.execPath = updater.execPath ?? process.execPath
    this.checkDirWritable = updater.checkDirWritable ?? probeDirectoryWritable
    // Fail closed on Windows until install-directory writability is confirmed so per-machine installs never UAC on quit.
    this.installDirWritable = this.platform !== 'win32'
  }

  get isSupported(): boolean {
    return this.supported
  }

  setSupported(supported: boolean): void {
    this.supported = supported
    if (supported && this.platform === 'win32') {
      void this.refreshInstallDirWritable()
    }
  }

  async refreshInstallDirWritable(): Promise<boolean> {
    if (this.platform !== 'win32') {
      this.installDirWritable = true
      return true
    }
    const writable = await this.checkDirWritable(win32.dirname(this.execPath))
    this.installDirWritable = writable
    if (this.supported) {
      this.applyTeamPolicy()
    }
    return writable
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
        this.installDirWritable && !required && !this.isMacStagingHeldForTeam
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
        this.installDirWritable &&
        !this.isMacStagingDeferred() &&
        !teamRules.defersMacStaging() &&
        this.requiredDownloadVersion !== version &&
        !teamRules.requires(version) &&
        teamRules.allows(version)
    }
  }

  /** Tells `orca open` not to start Orca again under the installer that runs once this process exits. */
  async recordInstallOnQuit(): Promise<void> {
    if (this.supported && this.hasFinishedDownload && !this.installDirWritable) {
      recordUpdaterOutcome({
        stage: 'install',
        trigger: 'quit',
        result: 'deferred',
        reason: 'install_dir_unwritable'
      })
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
    recordUpdaterOutcome({ stage: 'install', trigger: 'quit', result: 'succeeded', reason: 'none' })
    try {
      await writeFile(getQuitInstallMarkerPath(getCanonicalUserDataPath()), String(process.pid))
    } catch (error) {
      console.warn('[updater] Could not record the install on quit:', error)
    }
  }
}
