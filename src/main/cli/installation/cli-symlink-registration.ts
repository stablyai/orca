import { symlink } from 'node:fs/promises'
import type { CliInstallStatus } from '../../../shared/cli/cli-install-types'
import { isPermissionError } from '../../filesystem/permission-errors'
import {
  buildMacPrivilegedSymlinkReadableCommand,
  buildMacPrivilegedSymlinkTransaction,
  capturedExpectedEntry,
  inspectStableCommand,
  isSameDirectoryEntry,
  isUnreadableSymlink,
  quarantineCommandPath,
  type CommandQuarantine,
  type StableCommandInspection
} from './cli-command-filesystem-transaction'
import type { CliCommandInspection } from './cli-command-inspection'
import { discardQuarantinedCommand, restoreQuarantinedCommand } from './cli-command-quarantine'

/** Links the command to its launcher and unlinks it, setting the old entry aside until it is checked. */
export class CliSymlinkRegistration {
  constructor(
    private readonly deps: {
      platform: NodeJS.Platform
      inspection: Pick<CliCommandInspection, 'inspectSymlink'>
      resolveLauncherPath: () => Promise<string | null>
      runPrivileged: (command: string) => Promise<void>
    }
  ) {}

  async install(status: CliInstallStatus): Promise<void> {
    const commandPath = status.commandPath
    const launcherPath = status.launcherPath
    if (!commandPath || !launcherPath || status.state === 'installed') {
      return
    }
    if (await isSameDirectoryEntry(commandPath, launcherPath)) {
      throw new Error(`Refusing to register ${commandPath} as a link to itself.`)
    }

    const inspected = await this.inspectStableSymlink(commandPath, launcherPath)
    if (inspected.status.state === 'conflict') {
      throw new Error(
        `Refusing to replace non-Orca command at ${commandPath}. Remove it and register again if it is no longer needed.`
      )
    }
    if (inspected.status.state === 'installed') {
      return
    }

    const quarantine = await this.quarantineUnlessPrivileged(commandPath)
    if (!quarantine) {
      await this.runPrivilegedSymlinkTransaction('install', commandPath, launcherPath, inspected)
      const installed = await this.inspectStableSymlink(commandPath, launcherPath)
      if (installed.status.state !== 'installed') {
        throw new Error(`Could not register the Orca command at ${commandPath}.`)
      }
      return
    }

    if (!(await capturedExpectedEntry(quarantine, inspected))) {
      await restoreQuarantinedCommand(quarantine, commandPath)
      throw new Error(
        `Refusing to replace non-Orca command at ${commandPath}. Remove it and register again if it is no longer needed.`
      )
    }

    try {
      await symlink(launcherPath, commandPath)
    } catch (error) {
      await restoreQuarantinedCommand(quarantine, commandPath)
      throw error
    }
    await discardQuarantinedCommand(quarantine)
  }

  async remove(commandPath: string): Promise<void> {
    const launcherPath = await this.deps.resolveLauncherPath()
    if (!launcherPath) {
      throw new Error('The Orca CLI launcher is no longer available.')
    }
    const inspected = await this.inspectStableSymlink(commandPath, launcherPath)
    if (inspected.status.state === 'not_installed') {
      return
    }
    if (inspected.status.state === 'conflict') {
      throw new Error(`Refusing to remove non-Orca command at ${commandPath}.`)
    }

    const quarantine = await this.quarantineUnlessPrivileged(commandPath)
    if (!quarantine) {
      await this.runPrivilegedSymlinkTransaction('remove', commandPath, launcherPath, inspected)
      return
    }
    if (!(await capturedExpectedEntry(quarantine, inspected))) {
      await restoreQuarantinedCommand(quarantine, commandPath)
      throw new Error(`Refusing to remove non-Orca command at ${commandPath}.`)
    }
    await discardQuarantinedCommand(quarantine)
  }

  // Repair unreadable root-owned links before checking ownership.
  private async inspectStableSymlink(
    commandPath: string,
    launcherPath: string
  ): Promise<StableCommandInspection> {
    const inspect = () =>
      inspectStableCommand(commandPath, () =>
        this.deps.inspection.inspectSymlink(commandPath, launcherPath)
      )
    const inspected = await inspect()
    if (this.deps.platform !== 'darwin' || !isUnreadableSymlink(inspected)) {
      return inspected
    }
    await this.deps.runPrivileged(
      buildMacPrivilegedSymlinkReadableCommand({
        commandPath,
        expected: inspected.snapshot.identity
      })
    )
    const readable = await inspect()
    if (isUnreadableSymlink(readable)) {
      throw new Error(`Could not read the command at ${commandPath}.`)
    }
    return readable
  }

  /** Null when the directory is read-only, so only the privileged transaction can change it. */
  private async quarantineUnlessPrivileged(commandPath: string): Promise<CommandQuarantine | null> {
    try {
      return await quarantineCommandPath(commandPath)
    } catch (error) {
      if (this.deps.platform !== 'darwin' || !isPermissionError(error)) {
        throw error
      }
      return null
    }
  }

  private async runPrivilegedSymlinkTransaction(
    action: 'install' | 'remove',
    commandPath: string,
    launcherPath: string,
    inspected: StableCommandInspection
  ): Promise<void> {
    await this.deps.runPrivileged(
      buildMacPrivilegedSymlinkTransaction({ action, commandPath, launcherPath, inspected })
    )
  }
}
