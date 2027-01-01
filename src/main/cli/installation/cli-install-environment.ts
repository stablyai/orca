import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { LINUX_CLI_COMMAND_NAME } from '../packaged-assets/bundled-cli-launcher-path'
import { samePathEntry } from '../command-paths/cli-install-path-format'
import { DEFAULT_MAC_COMMAND_PATH, DEV_COMMAND_NAME } from './cli-install-constants'
import type { CliInstallerOptions } from './cli-installer-contracts'

/** Which Orca is registering, on which platform, and the folders it registers from and into. */
export type CliInstallEnvironment = Readonly<{
  platform: NodeJS.Platform
  isPackaged: boolean
  commandName: string
  userDataPath: string
  resourcesPath: string
  execPath: string
  appPath: string
  homePath: string
  localAppDataPath: string
  shellPath?: string
  processPathEnv: string | null
  commandPathOverride: string | null
  macCommandPath: string
}>

export function resolveCliInstallEnvironment(options: CliInstallerOptions): CliInstallEnvironment {
  const platform = options.platform ?? process.platform
  const isPackaged = options.isPackaged ?? getAppEnvironment().isPackaged()
  const userDataPath = options.userDataPath ?? getAppEnvironment().getPath('userData')
  const resourcesPath = options.resourcesPath ?? process.resourcesPath
  const execPath = options.execPath ?? process.execPath
  const appPath = options.appPath ?? getAppEnvironment().getAppPath()
  const homePath = options.homePath ?? homedir()
  const localAppDataPath =
    (options.localAppDataPath ?? process.env.LOCALAPPDATA)?.trim() ||
    join(homePath, 'AppData', 'Local')
  const processPathEnv = options.processPathEnv ?? process.env.PATH ?? process.env.Path ?? null
  const commandPathOverride =
    options.commandPathOverride ?? process.env.ORCA_CLI_INSTALL_PATH ?? null
  // Resolve once for hot status reads; Apple Silicon Macs may lack /usr/local/bin.
  const candidateMacPath = options.defaultMacCommandPath ?? DEFAULT_MAC_COMMAND_PATH
  const macCommandPath = existsSync(dirname(candidateMacPath))
    ? candidateMacPath
    : join(homePath, '.local', 'bin', 'orca')
  return {
    platform,
    isPackaged,
    commandName: resolveCommandName(platform, isPackaged, commandPathOverride),
    userDataPath,
    resourcesPath,
    execPath,
    appPath,
    homePath,
    localAppDataPath,
    shellPath: options.shellPath,
    processPathEnv,
    commandPathOverride,
    macCommandPath
  }
}

function resolveCommandName(
  platform: NodeJS.Platform,
  isPackaged: boolean,
  commandPathOverride: string | null
): string {
  if (!isPackaged && !commandPathOverride) {
    // Why: development builds must not claim the production shell command.
    return DEV_COMMAND_NAME
  }
  return platform === 'linux' ? LINUX_CLI_COMMAND_NAME : 'orca'
}

/** Packaged Windows ships the command itself, so its registration is only the PATH entry. */
export function isWindowsPackagedBundledCommand(
  environment: Pick<CliInstallEnvironment, 'platform' | 'isPackaged'>,
  commandPath: string | null,
  launcherPath: string | null
): boolean {
  return (
    environment.platform === 'win32' &&
    environment.isPackaged &&
    commandPath !== null &&
    launcherPath !== null &&
    samePathEntry('win32', commandPath, launcherPath)
  )
}
