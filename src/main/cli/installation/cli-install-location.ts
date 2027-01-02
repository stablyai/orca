import { realpath } from 'node:fs/promises'
import { basename, isAbsolute, join } from 'node:path'
import {
  isExecutableFile,
  samePathEntry,
  splitPathEntries,
  uniquePathEntries
} from '../command-paths/cli-install-path-format'
import {
  getBundledLauncherPath,
  LINUX_CLI_COMMAND_NAME
} from '../packaged-assets/bundled-cli-launcher-path'
import { isSameDirectoryEntry } from './cli-command-filesystem-transaction'
import type { CliCommandInspection } from './cli-command-inspection'
import { DEV_COMMAND_NAME, LINUX_TERMINAL_SHIM_DIR } from './cli-install-constants'
import type { CliInstallEnvironment } from './cli-install-environment'
import type { InstallSpec } from './cli-installer-contracts'

/** Chooses the path the command is registered at and whether it is a link or a wrapper script. */
export class CliInstallLocation {
  constructor(
    private readonly environment: CliInstallEnvironment,
    private readonly inspection: Pick<CliCommandInspection, 'inspectSymlink'>
  ) {}

  resolveInstallSpec(): InstallSpec | null {
    const commandPath = this.resolveCommandPath()
    if (!commandPath) {
      return null
    }

    if (this.environment.platform === 'darwin' || this.environment.platform === 'linux') {
      return {
        commandPath,
        installMethod: 'symlink'
      }
    }

    if (this.environment.platform === 'win32') {
      return {
        commandPath,
        installMethod: 'wrapper'
      }
    }

    return null
  }

  async resolveActiveInstallSpec(
    defaultSpec: InstallSpec,
    launcherPath: string
  ): Promise<InstallSpec> {
    if (
      this.environment.commandPathOverride ||
      this.environment.platform !== 'darwin' ||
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

  private async findActivePathCommand(
    launcherPath: string,
    defaultCommandPath: string
  ): Promise<string | null> {
    let reachedDefaultCommandPath = false
    for (const commandPath of this.getPathCommandCandidates(defaultCommandPath)) {
      const isDefaultCommandPath = samePathEntry(
        this.environment.platform,
        commandPath,
        defaultCommandPath
      )
      reachedDefaultCommandPath ||= isDefaultCommandPath

      if (!(await isExecutableFile(commandPath))) {
        continue
      }
      // Orca terminals put the launcher's own dir first on PATH.
      if (await isSameDirectoryEntry(commandPath, launcherPath)) {
        continue
      }

      const status = await this.inspection.inspectSymlink(commandPath, launcherPath)
      if (status.state !== 'not_installed') {
        if (reachedDefaultCommandPath && !isDefaultCommandPath && status.state === 'conflict') {
          // Installing in the empty default slot can shadow this command without replacing it.
          return null
        }
        // Match shell PATH precedence, including conflicts that shadow Orca.
        return commandPath
      }
    }
    return null
  }

  /** The deb/rpm links its own command into /usr/bin, which works without the user-scoped registration. */
  async findPackagedLinuxCommand(launcherPath: string): Promise<string | null> {
    const defaultCommandPath = this.resolveCommandPath()
    if (
      this.environment.platform !== 'linux' ||
      !this.environment.isPackaged ||
      this.environment.commandPathOverride ||
      !defaultCommandPath
    ) {
      return null
    }
    const terminalShim = join(
      this.environment.userDataPath,
      LINUX_TERMINAL_SHIM_DIR,
      LINUX_CLI_COMMAND_NAME
    )
    for (const commandPath of this.getPathCommandCandidates(defaultCommandPath)) {
      // A terminal can start anywhere, so an earlier relative entry can shadow the package.
      if (!isAbsolute(commandPath)) {
        return null
      }
      // Only the first command found runs, except Orca's own terminal shim and launcher folder.
      if (
        !(await isExecutableFile(commandPath)) ||
        (await isSameDirectoryEntry(commandPath, terminalShim).catch(() => false)) ||
        (await isSameDirectoryEntry(commandPath, launcherPath))
      ) {
        continue
      }
      // Resolve fully: /opt or the link itself can go through another symlink.
      const [command, launcher] = await Promise.all([
        realpath(commandPath).catch(() => null),
        realpath(launcherPath).catch(() => null)
      ])
      return command !== null && command === launcher ? commandPath : null
    }
    return null
  }

  private getPathCommandCandidates(defaultCommandPath: string): string[] {
    const commandName = basename(defaultCommandPath)
    if (this.environment.platform === 'linux') {
      // Empty PATH components search the current directory. Preserve spaces and symlink/.. segments.
      const entries =
        (this.environment.shellPath ?? this.environment.processPathEnv)?.split(':') ?? []
      return uniquePathEntries(
        'linux',
        entries.map((entry) => `${entry || '.'}/${commandName}`)
      )
    }
    const pathCandidates = splitPathEntries(
      this.environment.platform,
      this.environment.processPathEnv ?? ''
    ).map((entry) => join(entry, commandName))
    return uniquePathEntries(this.environment.platform, pathCandidates)
  }

  private resolveCommandPath(): string | null {
    if (this.environment.commandPathOverride) {
      return this.environment.commandPathOverride
    }

    if (!this.environment.isPackaged) {
      if (this.environment.platform === 'darwin') {
        return `/usr/local/bin/${DEV_COMMAND_NAME}`
      }
      if (this.environment.platform === 'linux') {
        return join(this.environment.homePath, '.local', 'bin', DEV_COMMAND_NAME)
      }
      if (this.environment.platform === 'win32') {
        return join(
          this.environment.localAppDataPath,
          'Programs',
          'Orca Dev',
          'bin',
          `${DEV_COMMAND_NAME}.cmd`
        )
      }
    }

    if (this.environment.platform === 'darwin') {
      return this.environment.macCommandPath
    }

    if (this.environment.platform === 'linux') {
      // Linux registration stays user-scoped; it has no privileged global install flow.
      return join(this.environment.homePath, '.local', 'bin', LINUX_CLI_COMMAND_NAME)
    }

    if (this.environment.platform === 'win32') {
      // Why: NSIS /D installs can live outside LOCALAPPDATA, so use the packaged resources dir as authoritative.
      return getBundledLauncherPath(this.environment.platform, this.environment.resourcesPath)
    }

    return null
  }
}
