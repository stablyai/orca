import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { windowsPowerShellPath } from '@orca/process-host/windows-system-binary'
import { writeShellWrapperFiles } from '../../pty/shell-startup/shell-wrapper-file-writer'
import { CLI_COMMAND_NAME } from '../../../shared/app-lifecycle/identity/product-identity'
import { getBundledLauncherPath } from '../packaged-assets/bundled-cli-launcher-path'
import { DEV_COMMAND_NAME } from '../installation/cli-install-constants'
import { buildColocatedWslLauncher, buildWslBridgeScript } from './wsl-cli-scripts'

/** Kairo's guest command is its own name; a dev build must not claim the production one. */
export function getWslCliCommandName(isPackaged: boolean): string {
  return isPackaged ? CLI_COMMAND_NAME : DEV_COMMAND_NAME
}

let warnedMissingRuntime = false

// Content-addressed, atomically published files let builds share userData without overwriting peers.
export function getManagedWslCliDir(opts: {
  isPackaged: boolean
  userDataPath: string
  resourcesPath?: string
}): string | null {
  const cliEntryPath = opts.isPackaged
    ? undefined
    : join(getAppEnvironment().getAppPath(), 'out', 'cli', 'index.js')
  const launcherPath = opts.isPackaged
    ? opts.resourcesPath && getBundledLauncherPath('win32', opts.resourcesPath)
    : process.execPath
  if (!launcherPath || !existsSync(cliEntryPath ?? launcherPath)) {
    if (!warnedMissingRuntime) {
      warnedMissingRuntime = true
      console.warn('[WSL CLI] Kairo CLI runtime is missing; WSL terminals will not provide it.')
    }
    return null
  }
  const launcher = buildColocatedWslLauncher(launcherPath, windowsPowerShellPath())
  const bridge = buildWslBridgeScript({ userDataPath: opts.userDataPath, cliEntryPath })
  const digest = createHash('sha256').update(launcher).update(bridge).digest('hex').slice(0, 20)
  const directory = join(opts.userDataPath, 'wsl-managed-cli', digest)
  const files = [
    [join(directory, getWslCliCommandName(opts.isPackaged)), launcher],
    [join(directory, 'kairo-wsl-bridge.ps1'), bridge]
  ] as const
  const ready =
    files.every(([path]) => existsSync(path)) ||
    writeShellWrapperFiles(files, '[WSL CLI]', 'WSL terminals will start without the Kairo CLI')
  return ready ? directory : null
}
