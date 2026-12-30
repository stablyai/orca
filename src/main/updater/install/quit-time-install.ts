import { writeFile } from 'node:fs/promises'
import { win32 } from 'node:path'
import { getQuitInstallMarkerPath } from '#shared/remote-runtime/bootstrap/quit-install-marker'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import { isMacInstallerReady } from '../mac-install/updater-mac-install'
import type { TeamUpdateRules } from '../lifecycle/team-update-rules'
import type { UpdateStatusPublisher } from '../lifecycle/update-status-publisher'
import type { UpdaterSettings } from '../lifecycle/updater-settings'
import { recordUpdaterOutcome } from '../lifecycle/updater-state'
import type { UpdateFeed } from '../releases/update-feed'

const WINDOWS_PROTECTED_ENV_KEYS = new Set(['programfiles', 'programfiles(x86)', 'programw6432'])

function normalizeWindowsPath(value: string): string {
  const trimmed = value.trim()
  return !trimmed || /^[a-z]:$/i.test(trimmed)
    ? trimmed.toLowerCase()
    : win32.normalize(trimmed).replace(/\\+$/, '').toLowerCase()
}

function protectedWindowsInstallRoots(env: NodeJS.ProcessEnv): string[] {
  const roots = new Set(['c:\\program files', 'c:\\program files (x86)'])
  for (const [key, raw] of Object.entries(env)) {
    const value = raw?.trim()
    const lower = key.toLowerCase()
    if (value && lower === 'systemdrive') {
      const drive = value.replace(/\\+$/, '')
      roots.add(normalizeWindowsPath(`${drive}\\Program Files`))
      roots.add(normalizeWindowsPath(`${drive}\\Program Files (x86)`))
    } else if (value && WINDOWS_PROTECTED_ENV_KEYS.has(lower)) {
      roots.add(normalizeWindowsPath(value))
    }
  }
  return [...roots]
}

/** Synchronous, zero-write check: per-machine Program Files installs require elevation on quit. */
export function isWindowsProtectedInstallDirectory(
  execPath: string,
  env: NodeJS.ProcessEnv = process.env,
  installDirectory?: string
): boolean {
  const roots = protectedWindowsInstallRoots(env)
  const dirs = [win32.dirname(execPath), ...(installDirectory ? [installDirectory] : [])]
    .map(normalizeWindowsPath)
    .filter(Boolean)
  return dirs.some((dir) => roots.some((root) => dir === root || dir.startsWith(`${root}\\`)))
}

/** Whether a download installs when Orca quits normally, or waits for a restart someone asked for. */
export class QuitTimeInstall {
  private supported = false
  private installDirWritable: boolean
  private hasFinishedDownload = false
  private requiredDownloadVersion: string | undefined
  private isMacStagingHeldForTeam = false
  private installDirectory: string | undefined

  constructor(
    private readonly updater: {
      settings: UpdaterSettings
      feed: UpdateFeed
      status: UpdateStatusPublisher
      teamRules: TeamUpdateRules
      platform?: NodeJS.Platform
      execPath?: string
      env?: NodeJS.ProcessEnv
      installDirectory?: string
    }
  ) {
    this.installDirectory = updater.installDirectory
    this.installDirWritable = this.computeInstallDirWritable()
  }

  private get platform(): NodeJS.Platform {
    return this.updater.platform ?? process.platform
  }

  private computeInstallDirWritable(): boolean {
    return (
      this.platform !== 'win32' ||
      !isWindowsProtectedInstallDirectory(
        this.updater.execPath ?? process.execPath,
        this.updater.env ?? process.env,
        this.installDirectory
      )
    )
  }

  private allowsPlatformQuitInstall(): boolean {
    // Windows NSIS silent quit install empties the install dir for 10-30s with no UI.
    return this.platform !== 'win32'
  }

  get isSupported(): boolean {
    return this.supported
  }

  get isInstallDirWritable(): boolean {
    return this.installDirWritable
  }

  setSupported(supported: boolean): void {
    this.supported = supported
  }

  setInstallDirectory(installDirectory: string | undefined): void {
    this.installDirectory = installDirectory
    this.installDirWritable = this.computeInstallDirWritable()
  }

  // These downloads reach Squirrel inside quitAndInstall, after the final policy check.
  isMacStagingDeferred(): boolean {
    return (
      this.platform === 'darwin' &&
      (this.isMacStagingHeldForTeam ||
        this.updater.settings.installMode === 'supervised-headless-serve')
    )
  }

  applyToOffer(required: boolean): void {
    const { feed, teamRules } = this.updater
    if (!feed.loadedUpdater) {
      return
    }
    if (!this.allowsPlatformQuitInstall()) {
      feed.loadedUpdater.autoInstallOnAppQuit = false
      return
    }
    if (this.supported) {
      this.isMacStagingHeldForTeam = teamRules.defersMacStaging()
      feed.loadedUpdater.autoInstallOnAppQuit =
        this.installDirWritable && !required && !this.isMacStagingHeldForTeam
    }
  }

  acceptsDownload(version: string, obsolete: boolean): boolean {
    const { feed, teamRules } = this.updater
    // electron-updater installs its last finished download on quit, even one Orca turns down here.
    this.hasFinishedDownload = true
    if (feed.loadedUpdater && !this.allowsPlatformQuitInstall()) {
      feed.loadedUpdater.autoInstallOnAppQuit = false
    }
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
    if (!feed.loadedUpdater) {
      return
    }
    if (!this.allowsPlatformQuitInstall()) {
      feed.loadedUpdater.autoInstallOnAppQuit = false
      return
    }
    if (this.supported) {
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
    if (!this.allowsPlatformQuitInstall()) {
      return
    }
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
    if (!installsOnQuit && !(this.platform === 'darwin' && isMacInstallerReady())) {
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
