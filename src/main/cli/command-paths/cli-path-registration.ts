import { stat } from 'node:fs/promises'
import { isAbsolute, join, win32 } from 'node:path'
import type { CliInstallStatus } from '#shared/cli/cli-install-types'
import { normalizePathEntry } from '#shared/shell/command-resolution/node-cli-command-resolution'
import { isUninstallerStagingDirectory } from '../../updater/lifecycle/windows-update-install-directory'
import {
  isWindowsPackagedBundledCommand,
  type CliInstallEnvironment
} from '../installation/cli-install-environment'
import { isWindowsUserPathPermissionError } from '../installation/cli-install-errors'
import type { CliInstallerOptions } from '../installation/cli-installer-contracts'
import { writeWindowsUserPath } from '../installation/cli-privileged-processes'
import { normalizeWindowsPath, samePathEntry, splitPathEntries } from './cli-install-path-format'
import {
  invalidateWindowsUserPathRegistryCache,
  readFreshWindowsUserPathRegistry,
  readWindowsUserPathRegistry,
  type WindowsUserPathReadResult
} from './windows-user-path-registry'

/** Whether the command's folder is on PATH, and its entry in the Windows user PATH. */
export class CliPathRegistration {
  private readonly readUserPath: () => Promise<WindowsUserPathReadResult>
  private readonly readUserPathForChange: () => Promise<WindowsUserPathReadResult>
  private readonly writeUserPath: (value: string, expandable: boolean) => Promise<void>
  private readonly invalidateUserPathCache: () => void
  private readonly windowsEnvironment: NodeJS.ProcessEnv

  constructor(
    private readonly environment: CliInstallEnvironment,
    options: CliInstallerOptions
  ) {
    this.readUserPath = options.userPathReader ?? readWindowsUserPathRegistry
    this.readUserPathForChange =
      options.userPathMutationReader ?? options.userPathReader ?? readFreshWindowsUserPathRegistry
    this.writeUserPath = options.userPathWriter ?? writeWindowsUserPath
    this.invalidateUserPathCache =
      options.userPathCacheInvalidator ?? invalidateWindowsUserPathRegistryCache
    this.windowsEnvironment = options.windowsEnvironment ?? process.env
  }

  async probePathConfiguration(
    pathDirectory: string
  ): Promise<{ configured: boolean | null; detail: string | null }> {
    if (this.environment.platform !== 'win32') {
      return {
        configured: splitPathEntries(
          this.environment.platform,
          this.environment.processPathEnv ?? ''
        ).some((entry) => samePathEntry(this.environment.platform, entry, pathDirectory)),
        detail: null
      }
    }

    const result = await this.readUserPath()
    if (result.state === 'unknown') {
      return { configured: null, detail: result.detail }
    }
    return {
      configured: splitPathEntries('win32', result.value).some((entry) =>
        samePathEntry('win32', entry, pathDirectory, this.windowsEnvironment, result.expandable)
      ),
      detail: null
    }
  }

  withPathInfo(
    status: CliInstallStatus,
    pathDirectory: string,
    pathProbe: { configured: boolean | null; detail: string | null }
  ): CliInstallStatus {
    const { configured: pathConfigured } = pathProbe
    if (
      isWindowsPackagedBundledCommand(this.environment, status.commandPath, status.launcherPath) &&
      status.state === 'installed' &&
      pathConfigured === false
    ) {
      return {
        ...status,
        pathDirectory,
        pathConfigured,
        state: 'not_installed',
        currentTarget: null,
        detail: `Register ${status.commandPath} to use Orca from Command Prompt or PowerShell.`
      }
    }

    if (pathConfigured === null) {
      return {
        ...status,
        pathDirectory,
        pathConfigured,
        detail:
          pathProbe.detail ??
          'The Orca launcher exists, but Orca could not check your Windows user PATH.'
      }
    }

    if (status.state !== 'installed') {
      return {
        ...status,
        pathDirectory,
        pathConfigured
      }
    }

    if (pathConfigured) {
      return {
        ...status,
        pathDirectory,
        pathConfigured
      }
    }

    return {
      ...status,
      pathDirectory,
      pathConfigured,
      detail:
        this.environment.platform === 'linux'
          ? `${status.commandPath} is registered, but ${pathDirectory} is not on PATH for this shell.`
          : `${status.commandPath} is registered. Restart your shell if the command is not visible yet.`
    }
  }

  async ensureWindowsPathEntry(pathDirectory: string): Promise<void> {
    const current = await this.readWindowsUserPathForMutation()
    const previousEntries = splitPathEntries('win32', current.value)
    // Older builds could register a failed update's temporary copy, which would still run first.
    const entries: string[] = []
    for (const entry of previousEntries) {
      if (!(await this.isFailedUpdateCommandDirectory(entry))) {
        entries.push(entry)
      }
    }
    if (
      !entries.some((entry) =>
        samePathEntry('win32', entry, pathDirectory, this.windowsEnvironment, current.expandable)
      )
    ) {
      entries.push(pathDirectory)
    } else if (entries.length === previousEntries.length) {
      return
    }
    await this.writeWindowsUserPathEntry(
      entries.join(';'),
      current.expandable,
      pathDirectory,
      'add'
    )
  }

  // A %VAR% can hold several folders, and Orca only ever wrote literal paths.
  private async isFailedUpdateCommandDirectory(entry: string): Promise<boolean> {
    const directory = normalizePathEntry('win32', entry)
    if (
      directory.includes('%') ||
      !isAbsolute(directory) ||
      !normalizeWindowsPath(directory).endsWith('\\resources\\bin') ||
      !isUninstallerStagingDirectory(win32.resolve(directory, '..', '..'))
    ) {
      return false
    }
    // Other NSIS applications use the same staging layout.
    return stat(join(directory, 'orca.exe'))
      .then((file) => file.isFile())
      .catch(() => false)
  }

  async removeWindowsPathEntry(pathDirectory: string): Promise<void> {
    if (this.environment.platform !== 'win32') {
      return
    }
    const current = await this.readWindowsUserPathForMutation()
    const entries = splitPathEntries('win32', current.value)
    const nextEntries = entries.filter(
      (entry) =>
        !samePathEntry('win32', entry, pathDirectory, this.windowsEnvironment, current.expandable)
    )
    if (nextEntries.length === entries.length) {
      return
    }
    await this.writeWindowsUserPathEntry(
      nextEntries.join(';'),
      current.expandable,
      pathDirectory,
      'remove'
    )
  }

  private async readWindowsUserPathForMutation(): Promise<{
    value: string | null
    expandable: boolean
  }> {
    const result = await this.readUserPathForChange()
    if (result.state === 'success') {
      return { value: result.value, expandable: result.expandable }
    }
    // Why: PATH is read-modify-write; continuing after a failed read could clobber the user's PATH with a partial value.
    throw new Error(`${result.detail} No PATH changes were made.`)
  }

  // Why: raw PowerShell errors reach the UI, so translate denied PATH writes (keeping the original as cause).
  private async writeWindowsUserPathEntry(
    value: string,
    expandable: boolean,
    pathDirectory: string,
    action: 'add' | 'remove'
  ): Promise<void> {
    try {
      await this.writeUserPath(value, expandable)
      this.invalidateUserPathCache()
    } catch (error) {
      if (!isWindowsUserPathPermissionError(error)) {
        throw error
      }
      const guidance =
        action === 'add'
          ? `Add this folder to your PATH manually: ${pathDirectory}. Or run Orca as an administrator and try again.`
          : `Remove this folder from your PATH manually: ${pathDirectory}. Or run Orca as an administrator and try again.`
      throw new Error(
        `Windows blocked updating your user PATH (access denied). This usually means your PATH environment variable is managed by Group Policy or your organization's device management. ${guidance}`,
        { cause: error }
      )
    }
  }
}
