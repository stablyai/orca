import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { access, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { windowsPowerShellPath } from '@orca/process-host/windows-system-binary'
import { writeShellWrapperFiles } from '../../pty/shell-startup/shell-wrapper-file-writer'
import {
  getBundledLauncherPath,
  LINUX_CLI_COMMAND_NAME
} from '../packaged-assets/bundled-cli-launcher-path'
import { DEV_COMMAND_NAME } from '../installation/cli-install-constants'
import { buildColocatedWslLauncher, buildWslBridgeScript } from './wsl-cli-scripts'

/** Packaged builds share `orca-ide` with guest registration; dev builds get their own name. */
export function getWslCliCommandName(isPackaged: boolean): string {
  return isPackaged ? LINUX_CLI_COMMAND_NAME : DEV_COMMAND_NAME
}

let warnedMissingRuntime = false

type ManagedWslCliOptions = {
  isPackaged: boolean
  userDataPath: string
  resourcesPath?: string
}

function managedWslCliRuntime(opts: ManagedWslCliOptions) {
  const cliEntryPath = opts.isPackaged
    ? undefined
    : join(getAppEnvironment().getAppPath(), 'out', 'cli', 'index.js')
  const launcherPath = opts.isPackaged
    ? opts.resourcesPath && getBundledLauncherPath('win32', opts.resourcesPath)
    : process.execPath
  return { launcherPath, cliEntryPath }
}

function warnMissingRuntime(): null {
  if (!warnedMissingRuntime) {
    warnedMissingRuntime = true
    console.warn('[WSL CLI] Orca CLI runtime is missing; WSL terminals will not provide it.')
  }
  return null
}

// Content-addressed files let builds share userData without overwriting peers.
function managedWslCliFiles(
  opts: ManagedWslCliOptions,
  launcherPath: string,
  cliEntryPath: string | undefined
) {
  const launcher = buildColocatedWslLauncher(launcherPath, windowsPowerShellPath())
  const bridge = buildWslBridgeScript({ userDataPath: opts.userDataPath, cliEntryPath })
  const digest = createHash('sha256').update(launcher).update(bridge).digest('hex').slice(0, 20)
  const directory = join(opts.userDataPath, 'wsl-managed-cli', digest)
  const files = [
    [join(directory, getWslCliCommandName(opts.isPackaged)), launcher],
    [join(directory, 'orca-wsl-bridge.ps1'), bridge]
  ] as const
  return { directory, files }
}

export function getManagedWslCliDir(opts: ManagedWslCliOptions): string | null {
  const { launcherPath, cliEntryPath } = managedWslCliRuntime(opts)
  if (!launcherPath || !existsSync(cliEntryPath ?? launcherPath)) {
    return warnMissingRuntime()
  }
  const { directory, files } = managedWslCliFiles(opts, launcherPath, cliEntryPath)
  const ready =
    files.every(([path]) => existsSync(path)) ||
    writeShellWrapperFiles(files, '[WSL CLI]', 'WSL terminals will start without the Orca CLI')
  return ready ? directory : null
}

export async function getManagedWslCliDirAsync(opts: ManagedWslCliOptions): Promise<string | null> {
  const { launcherPath, cliEntryPath } = managedWslCliRuntime(opts)
  if (!launcherPath || !(await readable(cliEntryPath ?? launcherPath))) {
    return warnMissingRuntime()
  }
  const { directory, files } = managedWslCliFiles(opts, launcherPath, cliEntryPath)
  try {
    await Promise.all(
      files.map(async ([path, contents]) => {
        if (await readable(path)) {
          return
        }
        await mkdir(directory, { recursive: true })
        const temporary = `${path}.orca-tmp-${randomUUID()}`
        try {
          await writeFile(temporary, contents, { mode: 0o644 })
          await rename(temporary, path)
        } finally {
          await rm(temporary, { force: true })
        }
      })
    )
    return directory
  } catch (error) {
    console.error('[WSL CLI] Failed to publish hook CLI files.', error)
    return null
  }
}

function readable(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false
  )
}
