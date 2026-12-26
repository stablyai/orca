import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { resolveGenerationStableLauncherPath } from '../appimage/appimage-generation-stable-launcher'
import type { CliAppImage } from '../appimage/cli-appimage'
import type { CliInstallEnvironment } from '../installation/cli-install-environment'
import { getBundledLauncherPath } from '../packaged-assets/bundled-cli-launcher-path'
import { ensureDevLauncher } from './cli-dev-launcher'

/** The launcher a registered command should run, or null when this build has none. */
export async function resolveCliLauncherPath(
  environment: CliInstallEnvironment,
  appImage: Pick<CliAppImage, 'hasUnverifiedRuntime' | 'isInUse' | 'resolveLauncherPath'>
): Promise<string | null> {
  const { platform, resourcesPath } = environment
  if (!['darwin', 'linux', 'win32'].includes(platform)) {
    return null
  }

  if (appImage.hasUnverifiedRuntime) {
    return null
  }

  if (appImage.isInUse) {
    return appImage.resolveLauncherPath()
  }

  if (environment.isPackaged) {
    const stableLauncher =
      platform === 'linux' ? resolveGenerationStableLauncherPath(resourcesPath) : null
    if (stableLauncher) {
      return stableLauncher
    }
    const bundledPath = getBundledLauncherPath(platform, resourcesPath)
    return bundledPath && existsSync(bundledPath) ? bundledPath : null
  }

  return ensureDevLauncher({
    platform,
    userDataPath: environment.userDataPath,
    execPath: environment.execPath,
    cliEntryPath: join(environment.appPath, 'out', 'cli', 'index.js'),
    commandName: environment.commandName
  })
}
