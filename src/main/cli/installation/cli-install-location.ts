import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { CliInstallStatus } from '../../../shared/cli/cli-install-types'
import {
  hasAppImagePathEnvironment,
  resolveAppImageRuntimeIdentity
} from '../../updater/linux-package/appimage-runtime-identity'
import {
  getAppImageCacheRootPath,
  resolveAppImageExtractedRoot,
  type AppImageExtractionOptions
} from '../appimage/appimage-extracted-root'
import { resolveGenerationStableLauncherPath } from '../appimage/appimage-generation-stable-launcher'
import {
  getBundledLauncherPath,
  LINUX_CLI_COMMAND_NAME
} from '../packaged-assets/bundled-cli-launcher-path'
import { DEFAULT_MAC_COMMAND_PATH, DEV_COMMAND_NAME } from './cli-install-constants'
import { ensureDevLauncher } from '../launchers/cli-dev-launcher'
import type { CliInstallerOptions, InstallSpec } from './cli-installer-contracts'
import {
  isExecutableFile,
  samePathEntry,
  splitPathEntries,
  uniquePathEntries
} from '../command-paths/cli-install-path-format'
import { runMacPrivilegedCommand, writeWindowsUserPath } from './cli-privileged-processes'
import { isSameDirectoryEntry } from './cli-command-filesystem-transaction'
import {
  invalidateWindowsUserPathRegistryCache,
  readFreshWindowsUserPathRegistry,
  readWindowsUserPathRegistry,
  type WindowsUserPathReadResult
} from '../command-paths/windows-user-path-registry'

export abstract class CliInstallLocation {
  protected abstract inspectSymlink(
    commandPath: string,
    launcherPath: string
  ): Promise<CliInstallStatus>
  protected abstract isLinuxAppImage(): boolean

  protected readonly platform: NodeJS.Platform
  protected readonly isPackaged: boolean
  protected readonly userDataPath: string
  protected readonly resourcesPath: string
  protected readonly execPathValue: string
  protected readonly appPathValue: string
  protected readonly homePath: string
  protected readonly localAppDataPath: string
  protected readonly processPathEnv: string | null
  protected readonly commandPathOverride: string | null
  protected readonly macCommandPath: string
  protected readonly privilegedRunner: (command: string) => Promise<void>
  protected readonly userPathReader: () => Promise<WindowsUserPathReadResult>
  protected readonly userPathMutationReader: () => Promise<WindowsUserPathReadResult>
  protected readonly userPathWriter: (value: string, expandable: boolean) => Promise<void>
  protected readonly userPathCacheInvalidator: () => void
  protected readonly windowsEnvironment: NodeJS.ProcessEnv
  protected readonly appImagePath: string | null
  protected readonly hasExplicitAppImagePath: boolean
  protected readonly hasUnverifiedAppImageRuntime: boolean
  protected readonly appImageCacheRootPath: string
  protected readonly appImageExtractRunner?: (appImagePath: string, cwd: string) => Promise<void>
  protected readonly appImageDeadlineAt?: number

  protected get commandName(): string {
    if (!this.isPackaged && !this.commandPathOverride) {
      // Why: development builds must not claim the production shell command.
      return DEV_COMMAND_NAME
    }
    return this.platform === 'linux' ? LINUX_CLI_COMMAND_NAME : 'orca'
  }

  constructor(options: CliInstallerOptions = {}) {
    this.platform = options.platform ?? process.platform
    this.isPackaged = options.isPackaged ?? getAppEnvironment().isPackaged()
    this.userDataPath = options.userDataPath ?? getAppEnvironment().getPath('userData')
    this.resourcesPath = options.resourcesPath ?? process.resourcesPath
    this.execPathValue = options.execPath ?? process.execPath
    this.appPathValue = options.appPath ?? getAppEnvironment().getAppPath()
    this.homePath = options.homePath ?? homedir()
    this.localAppDataPath =
      (options.localAppDataPath ?? process.env.LOCALAPPDATA)?.trim() ||
      join(this.homePath, 'AppData', 'Local')
    this.processPathEnv = options.processPathEnv ?? process.env.PATH ?? process.env.Path ?? null
    this.commandPathOverride =
      options.commandPathOverride ?? process.env.ORCA_CLI_INSTALL_PATH ?? null
    // Resolve once for hot status reads; Apple Silicon Macs may lack /usr/local/bin.
    const candidateMacPath = options.defaultMacCommandPath ?? DEFAULT_MAC_COMMAND_PATH
    this.macCommandPath = existsSync(dirname(candidateMacPath))
      ? candidateMacPath
      : join(this.homePath, '.local', 'bin', 'orca')
    this.privilegedRunner = options.privilegedRunner ?? runMacPrivilegedCommand
    this.userPathReader = options.userPathReader ?? readWindowsUserPathRegistry
    this.userPathMutationReader =
      options.userPathMutationReader ?? options.userPathReader ?? readFreshWindowsUserPathRegistry
    this.userPathWriter = options.userPathWriter ?? writeWindowsUserPath
    this.userPathCacheInvalidator =
      options.userPathCacheInvalidator ?? invalidateWindowsUserPathRegistryCache
    this.windowsEnvironment = options.windowsEnvironment ?? process.env
    const hasExplicitAppImagePath = Object.hasOwn(options, 'appImagePath')
    this.hasExplicitAppImagePath = hasExplicitAppImagePath
    const runtimeAppImageIdentity = resolveAppImageRuntimeIdentity({
      platform: this.platform,
      execPath: this.execPathValue,
      resourcesPath: this.resourcesPath
    })
    this.hasUnverifiedAppImageRuntime =
      this.platform === 'linux' &&
      this.isPackaged &&
      !hasExplicitAppImagePath &&
      hasAppImagePathEnvironment() &&
      !runtimeAppImageIdentity
    this.appImagePath =
      this.platform === 'linux' && this.isPackaged
        ? hasExplicitAppImagePath
          ? (options.appImagePath ?? null)
          : (runtimeAppImageIdentity?.appImagePath ?? null)
        : null
    this.appImageCacheRootPath =
      options.appImageCacheRootPath ?? getAppImageCacheRootPath(this.homePath)
    this.appImageExtractRunner = options.appImageExtractRunner
    this.appImageDeadlineAt = options.appImageDeadlineAt
  }

  protected resolveInstallSpec(): InstallSpec | null {
    const commandPath = this.resolveCommandPath()
    if (!commandPath) {
      return null
    }

    if (this.platform === 'darwin' || this.platform === 'linux') {
      return {
        commandPath,
        installMethod: 'symlink'
      }
    }

    if (this.platform === 'win32') {
      return {
        commandPath,
        installMethod: 'wrapper'
      }
    }

    return null
  }

  protected async resolveActiveInstallSpec(
    defaultSpec: InstallSpec,
    launcherPath: string,
    confirmedPath?: string
  ): Promise<InstallSpec> {
    if (confirmedPath !== undefined) {
      const allowed =
        confirmedPath === defaultSpec.commandPath ||
        (this.platform === 'darwin' &&
          !this.commandPathOverride &&
          this.getPathCommandCandidates(defaultSpec.commandPath).includes(confirmedPath))
      if (!allowed) {
        throw new Error('The confirmed CLI command path is no longer available.')
      }
      return { ...defaultSpec, commandPath: confirmedPath }
    }
    if (
      this.commandPathOverride ||
      this.platform !== 'darwin' ||
      defaultSpec.installMethod !== 'symlink'
    ) {
      return defaultSpec
    }

    const activeCommandPath = await this.findActivePathCommand(
      launcherPath,
      defaultSpec.commandPath
    )
    return activeCommandPath
      ? {
          commandPath: activeCommandPath,
          installMethod: defaultSpec.installMethod
        }
      : defaultSpec
  }

  protected async findActivePathCommand(
    launcherPath: string,
    defaultCommandPath: string
  ): Promise<string | null> {
    let reachedDefaultCommandPath = false
    for (const commandPath of this.getPathCommandCandidates(defaultCommandPath)) {
      const isDefaultCommandPath = samePathEntry(this.platform, commandPath, defaultCommandPath)
      reachedDefaultCommandPath ||= isDefaultCommandPath

      if (!(await isExecutableFile(commandPath))) {
        continue
      }
      // Orca terminals put the launcher's own dir first on PATH.
      if (await isSameDirectoryEntry(commandPath, launcherPath)) {
        continue
      }

      const status = await this.inspectSymlink(commandPath, launcherPath)
      if (status.state !== 'not_installed') {
        if (reachedDefaultCommandPath && !isDefaultCommandPath && status.state === 'conflict') {
          // Installing in the empty default slot can shadow this command without replacing it.
          continue
        }
        // Match shell PATH precedence, including conflicts that shadow Orca.
        return commandPath
      }
    }
    return null
  }

  protected getPathCommandCandidates(defaultCommandPath: string): string[] {
    const commandName = basename(defaultCommandPath)
    const pathCandidates = splitPathEntries(this.platform, this.processPathEnv ?? '').map((entry) =>
      join(entry, commandName)
    )
    return uniquePathEntries(this.platform, pathCandidates)
  }

  protected resolveCommandPath(): string | null {
    if (this.commandPathOverride) {
      return this.commandPathOverride
    }

    if (!this.isPackaged) {
      if (this.platform === 'darwin') {
        return `/usr/local/bin/${DEV_COMMAND_NAME}`
      }
      if (this.platform === 'linux') {
        return join(this.homePath, '.local', 'bin', DEV_COMMAND_NAME)
      }
      if (this.platform === 'win32') {
        return join(this.localAppDataPath, 'Programs', 'Orca Dev', 'bin', `${DEV_COMMAND_NAME}.cmd`)
      }
    }

    if (this.platform === 'darwin') {
      return this.macCommandPath
    }

    if (this.platform === 'linux') {
      // Linux registration stays user-scoped; it has no privileged global install flow.
      return join(this.homePath, '.local', 'bin', LINUX_CLI_COMMAND_NAME)
    }

    if (this.platform === 'win32') {
      // Why: NSIS /D installs can live outside LOCALAPPDATA, so use the packaged resources dir as authoritative.
      return getBundledLauncherPath(this.platform, this.resourcesPath)
    }

    return null
  }

  protected async resolveLauncherPath(): Promise<string | null> {
    if (!['darwin', 'linux', 'win32'].includes(this.platform)) {
      return null
    }

    if (this.hasUnverifiedAppImageRuntime) {
      return null
    }

    if (this.isLinuxAppImage()) {
      if (!this.appImagePath || !existsSync(this.appImagePath)) {
        return null
      }
      const extractionOptions = this.appImageExtractionOptions()
      return extractionOptions
        ? (resolveAppImageExtractedRoot(extractionOptions)?.stableLauncherPath ?? null)
        : null
    }

    if (this.isPackaged) {
      const stableLauncher =
        this.platform === 'linux' ? resolveGenerationStableLauncherPath(this.resourcesPath) : null
      if (stableLauncher) {
        return stableLauncher
      }
      const bundledPath = getBundledLauncherPath(this.platform, this.resourcesPath)
      return bundledPath && existsSync(bundledPath) ? bundledPath : null
    }

    return ensureDevLauncher({
      platform: this.platform,
      userDataPath: this.userDataPath,
      execPath: this.execPathValue,
      cliEntryPath: join(this.appPathValue, 'out', 'cli', 'index.js'),
      commandName: this.commandName
    })
  }

  protected appImageExtractionOptions(): AppImageExtractionOptions | null {
    return this.appImagePath
      ? {
          appImagePath: this.appImagePath,
          ...(!this.hasExplicitAppImagePath
            ? {
                runtimeIdentity: {
                  platform: this.platform,
                  execPath: this.execPathValue,
                  resourcesPath: this.resourcesPath
                }
              }
            : {}),
          cacheRootPath: this.appImageCacheRootPath,
          runExtract: this.appImageExtractRunner,
          deadlineAt: this.appImageDeadlineAt
        }
      : null
  }
}
