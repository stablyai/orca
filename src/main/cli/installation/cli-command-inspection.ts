import { existsSync } from 'node:fs'
import { lstat, readFile, readlink, realpath, stat } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import type { CliInstallMethod, CliInstallStatus } from '../../../shared/cli/cli-install-types'
import type { CliAppImage } from '../appimage/cli-appimage'
import { DEV_COMMAND_NAME, DEV_LAUNCHER_DIR } from './cli-install-constants'
import {
  buildWindowsForwarder,
  extractManagedUnixLauncherTarget
} from '../launchers/cli-dev-launcher'
import { isPermissionError } from '../../filesystem/permission-errors'
import {
  isWindowsPackagedBundledCommand,
  type CliInstallEnvironment
} from './cli-install-environment'
import { isPathInsideOrEqual } from '../command-paths/cli-install-path-format'
import { extractLegacyAppImageCliWrapperTarget } from '../appimage/legacy-appimage-cli-wrapper'
import { isOrcaPreferencesDomain } from '../../window/desktop-integration/macos-press-and-hold-default'
import { isFileMissing } from '../../../shared/errors/errno-code'

// Match after-install.sh's electron-builder name variants when reclaiming packaged launchers.
const PACKAGED_LINUX_LAUNCHER_DIRECTORIES = ['/opt/Orca', '/opt/orca-ide', '/opt/orca']

const MAC_APP_LAUNCHER_RE = /^(.*?\.app)[/\\]Contents[/\\]Resources[/\\]bin[/\\][^/\\]+$/

const OTHER_APP_READ_MS = 1000

/** The other Orca .app bundle that owns `target`, when `target` exists and is not in the bundle of
 *  `launcherPath`. A bundle that does not answer (a dead network volume) must not hold up its caller. */
export async function otherMacAppBundle(
  target: string | null,
  launcherPath: string
): Promise<string | null> {
  const other = target?.match(MAC_APP_LAUNCHER_RE)?.[1]
  if (!target || !other) {
    return null
  }
  return Promise.race([
    readOtherMacAppBundle(target, other, launcherPath),
    setTimeout(OTHER_APP_READ_MS, null, { ref: false })
  ])
}

async function readOtherMacAppBundle(
  target: string,
  other: string,
  launcherPath: string
): Promise<string | null> {
  const ours = launcherPath.match(MAC_APP_LAUNCHER_RE)?.[1]
  try {
    // realpath throws for a missing path. A missing app cannot take the link back.
    await realpath(target)
    // Another path to our own bundle is not another app. Compare the folder, not realpath's text:
    // macOS keeps /Applications and /System/Volumes/Data/Applications apart there.
    const oursOnDisk = ours ? await stat(ours).catch(() => null) : null
    const otherOnDisk = await stat(other)
    if (otherOnDisk.ino === oursOnDisk?.ino && otherOnDisk.dev === oursOnDisk.dev) {
      return null
    }
    // Users can rename or move Orca.app, so the bundle identifier decides, not the name.
    const plist = await readFile(join(other, 'Contents', 'Info.plist'), 'utf8')
    const bundleId = /<key>CFBundleIdentifier<\/key>\s*<string>([^<]*)<\/string>/
      .exec(plist)?.[1]
      ?.trim()
    return bundleId && isOrcaPreferencesDomain(bundleId) ? other : null
  } catch {
    return null
  }
}

export function isPackagedLinuxLauncherTarget(
  resolvedTarget: string,
  expectedName: string
): boolean {
  return PACKAGED_LINUX_LAUNCHER_DIRECTORIES.some(
    (directory) => resolvedTarget === `${directory}/resources/bin/${expectedName}`
  )
}

/** Says what is at a command path now: this Orca's command, an older one, or someone else's. */
export class CliCommandInspection {
  constructor(
    private readonly environment: CliInstallEnvironment,
    private readonly appImage: Pick<CliAppImage, 'ownsExtractedLauncher'>
  ) {}

  async inspectSymlink(commandPath: string, launcherPath: string): Promise<CliInstallStatus> {
    try {
      const stats = await lstat(commandPath)
      if (!stats.isSymbolicLink()) {
        if (stats.isFile()) {
          const currentContent = await readFile(commandPath, 'utf8').catch((error: unknown) => {
            if (isPermissionError(error)) {
              return null
            }
            throw error
          })
          const managedTarget = currentContent
            ? (extractManagedUnixLauncherTarget(currentContent) ??
              extractLegacyAppImageCliWrapperTarget(currentContent))
            : null
          if (managedTarget) {
            return this.buildStatus({
              commandPath,
              launcherPath,
              installMethod: 'symlink',
              supported: true,
              state: 'stale',
              currentTarget: managedTarget,
              detail: `${commandPath} contains an older Orca launcher.`
            })
          }
        }

        return this.buildStatus({
          commandPath,
          launcherPath,
          installMethod: 'symlink',
          supported: true,
          state: 'conflict',
          currentTarget: null,
          detail: `${commandPath} exists but is not an Orca symlink.`
        })
      }

      let currentTarget: string
      try {
        currentTarget = await readlink(commandPath)
      } catch (error) {
        if (!isPermissionError(error)) {
          throw error
        }
        // macOS cannot read old root-owned 0700 links; privileged repair must precede ownership checks.
        return this.buildStatus({
          commandPath,
          launcherPath,
          installMethod: 'symlink',
          supported: true,
          state: 'stale',
          currentTarget: null,
          detail: `${commandPath} cannot be read. Register again to repair it.`
        })
      }
      const resolvedCurrentTarget = resolve(dirname(commandPath), currentTarget)
      const resolvedLauncher = resolve(launcherPath)
      const isInstalled = resolvedCurrentTarget === resolvedLauncher && existsSync(resolvedLauncher)
      const isManagedStaleTarget =
        !isInstalled &&
        (resolvedCurrentTarget === resolvedLauncher ||
          this.isManagedSymlinkTarget(resolvedCurrentTarget, launcherPath))
      const otherApp = isManagedStaleTarget
        ? await otherMacAppBundle(resolvedCurrentTarget, resolvedLauncher)
        : null
      return this.buildStatus({
        commandPath,
        launcherPath,
        installMethod: 'symlink',
        supported: true,
        state: isInstalled ? 'installed' : isManagedStaleTarget ? 'stale' : 'conflict',
        currentTarget: resolvedCurrentTarget,
        detail: isInstalled
          ? `Registered at ${commandPath}.`
          : isManagedStaleTarget && otherApp
            ? `${commandPath} belongs to another Orca app (${otherApp}). Register replaces it. To switch back, register the CLI again in that app.`
            : isManagedStaleTarget
              ? `${commandPath} points to an older Orca launcher.`
              : `${commandPath} points to a non-Orca launcher.`
      })
    } catch (error) {
      if (isFileMissing(error)) {
        return this.buildStatus({
          commandPath,
          launcherPath,
          installMethod: 'symlink',
          supported: true,
          state: 'not_installed',
          currentTarget: null,
          detail: `Register ${commandPath} to use Orca from the terminal.`
        })
      }
      throw error
    }
  }

  private isManagedSymlinkTarget(resolvedTarget: string, launcherPath: string): boolean {
    const expectedName = basename(launcherPath)
    if (
      this.environment.isPackaged &&
      this.isSiblingDevLauncherTarget(resolvedTarget, expectedName)
    ) {
      return true
    }

    if (basename(resolvedTarget) !== expectedName) {
      return false
    }

    const devLauncherDir = resolve(this.environment.userDataPath, ...DEV_LAUNCHER_DIR)
    if (isPathInsideOrEqual(devLauncherDir, resolvedTarget)) {
      return true
    }

    if (this.environment.platform === 'darwin') {
      // Why: reclaim symlinks to an older Orca.app launcher, but never replace arbitrary user-owned symlinks.
      return /(?:^|[/\\])[^/\\]+\.app[/\\]Contents[/\\]Resources[/\\]bin[/\\][^/\\]+$/.test(
        resolvedTarget
      )
    }

    if (this.environment.platform === 'linux') {
      if (isPackagedLinuxLauncherTarget(resolvedTarget, expectedName)) {
        return true
      }
      return this.appImage.ownsExtractedLauncher(resolvedTarget)
    }

    return false
  }

  private isSiblingDevLauncherTarget(
    resolvedTarget: string,
    packagedLauncherName: string
  ): boolean {
    if (![packagedLauncherName, DEV_COMMAND_NAME].includes(basename(resolvedTarget))) {
      return false
    }

    const packagedUserDataPath = resolve(this.environment.userDataPath)
    const siblingDevUserDataPath = `${packagedUserDataPath}-dev`
    const siblingDevLauncherDir = resolve(siblingDevUserDataPath, ...DEV_LAUNCHER_DIR)

    // Why: dev builds generate launchers under the sibling `*-dev` profile; packaged Orca must reclaim that command.
    return (
      basename(siblingDevUserDataPath) === `${basename(packagedUserDataPath)}-dev` &&
      isPathInsideOrEqual(siblingDevLauncherDir, resolvedTarget)
    )
  }

  async inspectWindowsWrapper(
    commandPath: string,
    launcherPath: string
  ): Promise<CliInstallStatus> {
    try {
      const stats = await lstat(commandPath)
      if (!stats.isFile()) {
        return this.buildStatus({
          commandPath,
          launcherPath,
          installMethod: 'wrapper',
          supported: true,
          state: 'conflict',
          currentTarget: null,
          detail: `${commandPath} exists but is not an Orca launcher script.`
        })
      }

      if (isWindowsPackagedBundledCommand(this.environment, commandPath, launcherPath)) {
        return this.buildStatus({
          commandPath,
          launcherPath,
          installMethod: 'wrapper',
          supported: true,
          state: 'installed',
          currentTarget: launcherPath,
          detail: `Registered at ${commandPath}.`
        })
      }

      const currentContent = await readFile(commandPath, 'utf8')
      const expectedContent = buildWindowsForwarder(launcherPath)
      return this.buildStatus({
        commandPath,
        launcherPath,
        installMethod: 'wrapper',
        supported: true,
        state: currentContent === expectedContent ? 'installed' : 'stale',
        currentTarget: launcherPath,
        detail:
          currentContent === expectedContent
            ? `Registered at ${commandPath}.`
            : `${commandPath} points to a different launcher.`
      })
    } catch (error) {
      if (isFileMissing(error)) {
        return this.buildStatus({
          commandPath,
          launcherPath,
          installMethod: 'wrapper',
          supported: true,
          state: 'not_installed',
          currentTarget: null,
          detail: `Register ${commandPath} to use Orca from Command Prompt or PowerShell.`
        })
      }
      throw error
    }
  }

  private buildStatus(args: {
    commandPath: string
    launcherPath: string
    installMethod: CliInstallMethod
    supported: boolean
    state: CliInstallStatus['state']
    currentTarget: string | null
    detail: string | null
  }): CliInstallStatus {
    return {
      platform: this.environment.platform,
      commandName: this.environment.commandName,
      commandPath: args.commandPath,
      pathDirectory: dirname(args.commandPath),
      pathConfigured: false,
      launcherPath: args.launcherPath,
      installMethod: args.installMethod,
      supported: args.supported,
      state: args.state,
      currentTarget: args.currentTarget,
      unsupportedReason: null,
      detail: args.detail
    }
  }
}
