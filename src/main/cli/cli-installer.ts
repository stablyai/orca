import { randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { dirname, win32 } from 'node:path'
import type { CliInstallStatus } from '#shared/cli/cli-install-types'
import { errorMessage } from '#shared/errors/error-message'
import {
  renameFileWithWindowsRetryAsync,
  retryWindowsFileOperationAsync
} from '#shared/file-write/windows-retry-file-operations'
import { isUninstallerStagingDirectory } from '../windows/windows-uninstaller-staging'
import { CliAppImage } from './appimage/cli-appimage'
import { CliPathRegistration } from './command-paths/cli-path-registration'
import { CliCommandInspection } from './installation/cli-command-inspection'
import {
  isWindowsPackagedBundledCommand,
  resolveCliInstallEnvironment,
  type CliInstallEnvironment
} from './installation/cli-install-environment'
import { CliInstallLocation } from './installation/cli-install-location'
import type { CliInstallerOptions } from './installation/cli-installer-contracts'
import { runMacPrivilegedCommand } from './installation/cli-privileged-processes'
import { CliSymlinkRegistration } from './installation/cli-symlink-registration'
import { LegacyLinuxCommand } from './installation/legacy-linux-command'
import { buildOlderWindowsForwarder, buildWindowsForwarder } from './launchers/cli-dev-launcher'
import { resolveCliLauncherPath } from './launchers/cli-launcher-path'
import { removeLinuxBareOrcaDispatcher } from './launchers/linux-bare-orca-dispatcher'

/** Registers the terminal command for this Orca, reports its state, and removes it. */
export class CliInstaller {
  private readonly environment: CliInstallEnvironment
  private readonly appImage: CliAppImage
  private readonly inspection: CliCommandInspection
  private readonly location: CliInstallLocation
  private readonly symlinkCommand: CliSymlinkRegistration
  private readonly legacyLinuxCommand: LegacyLinuxCommand
  private readonly pathRegistration: CliPathRegistration

  constructor(options: CliInstallerOptions = {}) {
    const environment = resolveCliInstallEnvironment(options)
    this.environment = environment
    this.appImage = new CliAppImage(environment, options)
    this.inspection = new CliCommandInspection(environment, this.appImage)
    this.location = new CliInstallLocation(environment, this.inspection)
    this.symlinkCommand = new CliSymlinkRegistration({
      platform: environment.platform,
      inspection: this.inspection,
      resolveLauncherPath: () => this.resolveLauncherPath(),
      runPrivileged: options.privilegedRunner ?? runMacPrivilegedCommand
    })
    this.legacyLinuxCommand = new LegacyLinuxCommand(environment, this.appImage, this.inspection)
    this.pathRegistration = new CliPathRegistration(environment, options)
  }

  isAppImageRegistrationOwnedBySibling(status: CliInstallStatus): boolean {
    return (
      status.currentTarget === status.launcherPath &&
      this.appImage.isInstalledLauncherOwnedBySibling()
    )
  }

  async getStatus(): Promise<CliInstallStatus> {
    const defaultSpec = this.location.resolveInstallSpec()
    if (!defaultSpec) {
      return {
        platform: this.environment.platform,
        commandName: this.environment.commandName,
        commandPath: null,
        pathDirectory: null,
        pathConfigured: false,
        launcherPath: null,
        installMethod: null,
        supported: false,
        state: 'unsupported',
        currentTarget: null,
        unsupportedReason: 'platform_not_supported',
        detail: 'CLI registration is not implemented on this platform.'
      }
    }

    const isFailedUpdateCopy =
      this.environment.platform === 'win32' &&
      this.environment.isPackaged &&
      isUninstallerStagingDirectory(win32.dirname(this.environment.resourcesPath))
    // Registering a failed update's temporary copy would put a folder on PATH that soon disappears.
    const launcherPath = isFailedUpdateCopy ? null : await this.resolveLauncherPath()
    if (!launcherPath) {
      const detail = isFailedUpdateCopy
        ? 'Orca is running from a temporary folder left by a failed update. Reinstall Orca to use the CLI in other terminals.'
        : this.appImage.hasUnverifiedRuntime
          ? 'Orca could not verify the inherited AppImage runtime identity, so CLI registration is unavailable.'
          : this.appImage.isInUse
            ? `The AppImage file at ${this.appImage.path} is missing. Move it back or re-run CLI registration from the current AppImage location.`
            : this.environment.isPackaged
              ? 'The bundled CLI launcher is missing from this Orca build.'
              : 'Development mode uses a generated launcher for validation only.'
      return {
        platform: this.environment.platform,
        commandName: this.environment.commandName,
        commandPath: defaultSpec.commandPath,
        pathDirectory: dirname(defaultSpec.commandPath),
        pathConfigured: false,
        launcherPath: null,
        installMethod: defaultSpec.installMethod,
        supported: false,
        state: 'unsupported',
        currentTarget: null,
        unsupportedReason: this.environment.isPackaged
          ? 'launcher_missing'
          : 'launch_mode_unavailable',
        detail
      }
    }

    return this.getStatusForLauncher(launcherPath)
  }

  private async getStatusForLauncher(launcherPath: string): Promise<CliInstallStatus> {
    const defaultSpec = this.location.resolveInstallSpec()
    if (!defaultSpec) {
      throw new Error('CLI registration is not implemented on this platform.')
    }
    const spec = await this.location.resolveActiveInstallSpec(defaultSpec, launcherPath)
    const inspectedStatus =
      spec.installMethod === 'symlink'
        ? await this.inspection.inspectSymlink(spec.commandPath, launcherPath)
        : await this.inspection.inspectWindowsWrapper(spec.commandPath, launcherPath)
    const baseStatus =
      inspectedStatus.state === 'installed' && this.appImage.isInstalledLauncherOutdated()
        ? {
            ...inspectedStatus,
            state: 'stale' as const,
            detail: `${spec.commandPath} does not point to the current Orca AppImage payload.`
          }
        : inspectedStatus
    const pathDirectory = dirname(spec.commandPath)
    const pathProbe = await this.pathRegistration.probePathConfiguration(pathDirectory)
    const status = this.pathRegistration.withPathInfo(baseStatus, pathDirectory, pathProbe)
    // An AppImage's outdated registration also resolves to its launcher, but still needs repair.
    const packagedCommandPath =
      this.appImage.isInUse || (status.state === 'installed' && status.pathConfigured)
        ? null
        : await this.location.findPackagedLinuxCommand(launcherPath).catch(() => null)
    return packagedCommandPath ? { ...status, packagedCommandPath } : status
  }

  async install(): Promise<CliInstallStatus> {
    return this.appImage.runExclusive(() => this.installUnlocked())
  }

  private async installUnlocked(): Promise<CliInstallStatus> {
    const initialStatus = await this.getStatus()
    if (
      !initialStatus.supported ||
      !initialStatus.commandPath ||
      !initialStatus.launcherPath ||
      !initialStatus.installMethod
    ) {
      throw new Error(initialStatus.detail ?? 'CLI registration is unavailable on this build.')
    }
    if (initialStatus.state === 'conflict') {
      throw new Error(
        `Refusing to replace non-Orca command at ${initialStatus.commandPath}. Remove it and register again if it is no longer needed.`
      )
    }
    const extractedRoot = await this.appImage.ensurePayload()
    const status = extractedRoot
      ? await this.getStatusForLauncher(extractedRoot.stableLauncherPath)
      : initialStatus
    if (!status.supported || !status.commandPath || !status.launcherPath || !status.installMethod) {
      throw new Error(status.detail ?? 'CLI registration is unavailable on this build.')
    }
    if (status.state === 'conflict') {
      throw new Error(
        `Refusing to replace non-Orca command at ${status.commandPath}. Remove it and register again if it is no longer needed.`
      )
    }

    if (status.installMethod === 'symlink') {
      await this.symlinkCommand.install(status)
      await this.legacyLinuxCommand.removeIfManaged(status.launcherPath)
    } else if (
      isWindowsPackagedBundledCommand(this.environment, status.commandPath, status.launcherPath)
    ) {
      // Why: packaged Windows already ships resources/bin/orca.exe; registration only owns the PATH entry.
    } else {
      await mkdir(dirname(status.commandPath), { recursive: true })
      await writeFile(status.commandPath, buildWindowsForwarder(status.launcherPath), 'utf8')
    }

    if (this.environment.platform === 'win32') {
      await this.pathRegistration.ensureWindowsPathEntry(dirname(status.commandPath))
    }
    if (extractedRoot) {
      await this.appImage.pruneOtherPayloads(extractedRoot)
    }

    return extractedRoot
      ? this.getStatusForLauncher(extractedRoot.stableLauncherPath)
      : this.getStatus()
  }

  /** False while the folder is missing from PATH: one Register then writes the file and PATH. */
  async canRefreshOlderWindowsForwarder(status: CliInstallStatus): Promise<boolean> {
    const { state, pathConfigured, commandPath, launcherPath } = status
    return (
      state === 'stale' &&
      pathConfigured !== false &&
      commandPath !== null &&
      launcherPath !== null &&
      this.isOlderWindowsForwarderFile(commandPath, launcherPath)
    )
  }

  /** Rewrites only an unchanged command file from an older Orca; PATH stays as it is. */
  async refreshOlderWindowsForwarder(status: CliInstallStatus): Promise<void> {
    const { commandPath, launcherPath } = status
    if (!commandPath || !launcherPath || !(await this.canRefreshOlderWindowsForwarder(status))) {
      return
    }
    const temporaryPath = `${commandPath}.${process.pid}.${randomUUID()}.tmp`
    const temporaryFile = await open(temporaryPath, 'wx')
    try {
      try {
        await temporaryFile.writeFile(buildWindowsForwarder(launcherPath))
      } finally {
        await temporaryFile.close()
      }
      await renameFileWithWindowsRetryAsync(temporaryPath, commandPath, () =>
        this.isOlderWindowsForwarderFile(commandPath, launcherPath)
      )
    } finally {
      await retryWindowsFileOperationAsync(() => rm(temporaryPath, { force: true })).catch(
        (error) =>
          console.warn('[cli] Failed to remove a temporary command file:', errorMessage(error))
      )
    }
  }

  private async isOlderWindowsForwarderFile(
    commandPath: string,
    launcherPath: string
  ): Promise<boolean> {
    const olderForwarder = buildOlderWindowsForwarder(launcherPath)
    if (!olderForwarder) {
      return false
    }
    const stats = await lstat(commandPath)
    return (
      stats.isFile() &&
      stats.size === olderForwarder.length &&
      olderForwarder.equals(await readFile(commandPath))
    )
  }

  async remove(): Promise<CliInstallStatus> {
    return this.appImage.runExclusive(() => this.removeUnlocked())
  }

  private async removeUnlocked(): Promise<CliInstallStatus> {
    await this.removeLinuxBareOrcaDispatcher()
    const status = await this.getStatus()
    if (!status.supported || !status.commandPath || !status.launcherPath || !status.installMethod) {
      await this.appImage.removePayloads()
      return status
    }
    if (status.state === 'not_installed') {
      await this.legacyLinuxCommand.removeIfManaged(status.launcherPath)
      if (this.environment.platform === 'win32') {
        await this.pathRegistration.removeWindowsPathEntry(dirname(status.commandPath))
        return this.getStatus()
      }
      await this.appImage.removePayloads()
      return status
    }
    if (status.state === 'conflict') {
      throw new Error(`Refusing to remove non-Orca command at ${status.commandPath}.`)
    }
    if (
      status.state === 'stale' &&
      status.installMethod !== 'symlink' &&
      !(await this.isOlderWindowsForwarderFile(status.commandPath, status.launcherPath))
    ) {
      throw new Error(`Refusing to remove a command not owned by Orca at ${status.commandPath}.`)
    }

    if (status.state === 'stale' && this.isAppImageRegistrationOwnedBySibling(status)) {
      await this.appImage.removePayloads()
      return this.getStatus()
    }

    if (status.installMethod === 'symlink') {
      await this.symlinkCommand.remove(status.commandPath)
      await this.legacyLinuxCommand.removeIfManaged(status.launcherPath)
    } else if (
      isWindowsPackagedBundledCommand(this.environment, status.commandPath, status.launcherPath)
    ) {
      await this.pathRegistration.removeWindowsPathEntry(dirname(status.commandPath))
    } else {
      await unlink(status.commandPath)
      await this.pathRegistration.removeWindowsPathEntry(dirname(status.commandPath))
    }

    await this.appImage.removePayloads()
    return this.getStatus()
  }

  private resolveLauncherPath(): Promise<string | null> {
    return resolveCliLauncherPath(this.environment, this.appImage)
  }

  // Removing the `orca` command also retires the bare-name dispatcher headless serve installed.
  private async removeLinuxBareOrcaDispatcher(): Promise<void> {
    if (this.environment.platform !== 'linux' || this.environment.commandPathOverride) {
      return
    }
    try {
      await removeLinuxBareOrcaDispatcher(this.environment.homePath)
    } catch (error) {
      console.warn('[cli] Could not remove the bare orca dispatcher:', errorMessage(error))
    }
  }
}
