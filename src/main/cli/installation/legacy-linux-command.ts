import { basename, dirname, join, resolve } from 'node:path'
import { errorMessage } from '../../../shared/errors/error-message'
import type { CliAppImage } from '../appimage/cli-appimage'
import { isPathInsideOrEqual } from '../command-paths/cli-install-path-format'
import {
  capturedExpectedEntry,
  inspectStableCommand,
  quarantineCommandPath,
  type StableCommandInspection
} from './cli-command-filesystem-transaction'
import { isPackagedLinuxLauncherTarget, type CliCommandInspection } from './cli-command-inspection'
import { discardQuarantinedCommand, restoreQuarantinedCommand } from './cli-command-quarantine'
import { DEV_LAUNCHER_DIR, LEGACY_LINUX_COMMAND_NAME } from './cli-install-constants'
import type { CliInstallEnvironment } from './cli-install-environment'

/** The bare `orca` command that older Linux builds registered, before it was renamed. */
export class LegacyLinuxCommand {
  constructor(
    private readonly environment: CliInstallEnvironment,
    private readonly appImage: Pick<CliAppImage, 'path' | 'ownsExtractedLauncher'>,
    private readonly inspection: Pick<CliCommandInspection, 'inspectSymlink'>
  ) {}

  async removeIfManaged(launcherPath: string | null): Promise<void> {
    if (
      this.environment.platform !== 'linux' ||
      this.environment.commandPathOverride ||
      !launcherPath
    ) {
      return
    }

    const commandPath = join(this.environment.homePath, '.local', 'bin', LEGACY_LINUX_COMMAND_NAME)
    try {
      const inspected = await this.inspectStableLegacyCommand(commandPath, launcherPath)
      if (!inspected?.managed) {
        return
      }
      const quarantine = await quarantineCommandPath(commandPath)
      if (!(await capturedExpectedEntry(quarantine, inspected))) {
        await restoreQuarantinedCommand(quarantine, commandPath)
        return
      }
      await discardQuarantinedCommand(quarantine)
    } catch (error) {
      // Why: the new command is already registered; leave legacy cleanup for a later attempt.
      console.warn(
        `[cli] Could not remove the legacy command at ${commandPath}:`,
        errorMessage(error)
      )
    }
  }

  private isManagedLegacyLinuxTarget(resolvedTarget: string, launcherPath: string): boolean {
    const legacyLauncherPath = resolve(dirname(launcherPath), LEGACY_LINUX_COMMAND_NAME)
    if (resolvedTarget === legacyLauncherPath) {
      return true
    }

    if (basename(resolvedTarget) !== LEGACY_LINUX_COMMAND_NAME) {
      return false
    }

    if (isPackagedLinuxLauncherTarget(resolvedTarget, LEGACY_LINUX_COMMAND_NAME)) {
      return true
    }

    const devLauncherDir = resolve(this.environment.userDataPath, ...DEV_LAUNCHER_DIR)
    if (isPathInsideOrEqual(devLauncherDir, resolvedTarget)) {
      return true
    }

    return this.appImage.ownsExtractedLauncher(resolvedTarget, LEGACY_LINUX_COMMAND_NAME)
  }

  private async inspectStableLegacyCommand(
    commandPath: string,
    launcherPath: string
  ): Promise<
    | (Pick<StableCommandInspection, 'fileSha256' | 'rawSymlinkTarget'> & {
        snapshot: NonNullable<StableCommandInspection['snapshot']>
        managed: boolean
      })
    | null
  > {
    const inspected = await inspectStableCommand(commandPath, () =>
      this.inspection.inspectSymlink(commandPath, launcherPath)
    )
    if (!inspected.snapshot) {
      return null
    }
    const resolvedTarget = inspected.rawSymlinkTarget
      ? resolve(dirname(commandPath), inspected.rawSymlinkTarget)
      : inspected.status.currentTarget
    return {
      fileSha256: inspected.fileSha256,
      rawSymlinkTarget: inspected.rawSymlinkTarget,
      snapshot: inspected.snapshot,
      managed: Boolean(
        resolvedTarget &&
        (this.isManagedLegacyLinuxTarget(resolvedTarget, launcherPath) ||
          (this.appImage.path && resolve(resolvedTarget) === resolve(this.appImage.path)))
      )
    }
  }
}
