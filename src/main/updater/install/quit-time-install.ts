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

const WINDOWS_PROTECTED_ENV_KEYS = [
  ['ProgramFiles', 'PROGRAMFILES'],
  ['ProgramFiles(x86)', 'PROGRAMFILES(X86)'],
  ['ProgramW6432', 'PROGRAMW6432']
] as const

function readEnvValue(env: NodeJS.ProcessEnv, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = env[key]?.trim()
    if (value) {
      return value
    }
  }
  return undefined
}

function normalizeWindowsPath(value: string): string {
  const trimmed = value.trim()
  if (!trimmed || /^[a-z]:$/i.test(trimmed)) {
    return trimmed.toLowerCase()
  }
  return win32.normalize(trimmed).replace(/\\+$/, '').toLowerCase()
}

function isWithinWindowsDirectory(directory: string, root: string): boolean {
  const normalizedDirectory = normalizeWindowsPath(directory)
  const normalizedRoot = normalizeWindowsPath(root)
  if (!normalizedDirectory || !normalizedRoot) {
    return false
  }
  return (
    normalizedDirectory === normalizedRoot || normalizedDirectory.startsWith(`${normalizedRoot}\\`)
  )
}

function protectedWindowsInstallRoots(env: NodeJS.ProcessEnv): string[] {
  const roots = WINDOWS_PROTECTED_ENV_KEYS.map((keys) => readEnvValue(env, keys)).filter(
    (root): root is string => Boolean(root)
  )
  if (roots.length > 0) {
    return roots
  }
  const systemDrive = readEnvValue(env, ['SystemDrive', 'SYSTEMDRIVE']) || 'C:'
  return [`${systemDrive}\\Program Files`, `${systemDrive}\\Program Files (x86)`]
}

/** Synchronous, zero-write check: per-machine Program Files installs require elevation on quit. */
export function isWindowsProtectedInstallDirectory(
  execPath: string,
  env: NodeJS.ProcessEnv = process.env,
  installDirectory?: string
): boolean {
  const roots = protectedWindowsInstallRoots(env)
  const directories = [win32.dirname(execPath), ...(installDirectory ? [installDirectory] : [])]
  return directories.some((directory) =>
    roots.some((root) => isWithinWindowsDirectory(directory, root))
  )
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
  private readonly env: NodeJS.ProcessEnv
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
    this.platform = updater.platform ?? process.platform
    this.execPath = updater.execPath ?? process.execPath
    this.env = updater.env ?? process.env
    this.installDirectory = updater.installDirectory
    this.installDirWritable = this.computeInstallDirWritable()
  }

  private computeInstallDirWritable(): boolean {
    if (this.platform !== 'win32') {
      return true
    }
    return !isWindowsProtectedInstallDirectory(this.execPath, this.env, this.installDirectory)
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
    recordUpdaterOutcome({ stage: 'install', trigger: 'quit', result: 'handoff', reason: 'none' })
    try {
      await writeFile(getQuitInstallMarkerPath(getCanonicalUserDataPath()), String(process.pid))
    } catch (error) {
      console.warn('[updater] Could not record the install on quit:', error)
    }
  }
}
