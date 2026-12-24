import { app } from 'electron'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import type { ProcessResult, ProcessSpec } from '@orca/process-host/process-spec'
import { stageClipboardPublisher } from './clipboard-publisher-executable'
import { envWithoutAppImageRuntime } from '../../pty/shell-startup/appimage-terminal-env'
import { isLegacyAppImageRuntimeIdentity } from '../../updater/linux-package/linux-update-package-type'

let stagedPublisher: Promise<string> | undefined

export function waylandClipboardHelperPath(): string | Promise<string> {
  const source = app.isPackaged
    ? join(process.resourcesPath, 'bin', 'orca-wayland-clipboard')
    : join(
        app.getAppPath(),
        'native',
        'wayland-clipboard',
        '.build',
        process.arch,
        'orca-wayland-clipboard'
      )
  if (
    !app.isPackaged ||
    !isLegacyAppImageRuntimeIdentity({
      appImagePath: process.env.APPIMAGE,
      appDirPath: process.env.APPDIR,
      execPath: process.execPath,
      resourcesPath: process.resourcesPath
    })
  ) {
    return source
  }
  // A detached owner must not execute pages from an AppImage mount after Orca exits.
  stagedPublisher ??= stageClipboardPublisher(source, app.getPath('userData')).catch(
    (error: unknown) => {
      stagedPublisher = undefined
      throw error
    }
  )
  return stagedPublisher
}

export async function runWaylandClipboardHelper(
  spec: Omit<ProcessSpec, 'program' | 'env'>
): Promise<ProcessResult> {
  return runProcess({
    ...spec,
    program: await waylandClipboardHelperPath(),
    env: envWithoutAppImageRuntime(process.env)
  })
}
