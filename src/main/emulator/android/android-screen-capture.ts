import { join } from 'node:path'
import { readCaptureFile, withCaptureTempDir } from '../emulator-screen-capture'
import type { AndroidCommandRunner } from './android-command-runner'
import type { AndroidSdkPaths } from './android-sdk-discovery'
import { ensureAdbOk } from './android-adb-result'
import { androidShellArgs } from './android-input-commands'

function deviceCapturePath(extension: string): string {
  return `/sdcard/orca-capture-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${extension}`
}

async function pullCapture(
  runner: AndroidCommandRunner,
  sdk: AndroidSdkPaths,
  serial: string,
  remotePath: string,
  label: string
): Promise<Buffer> {
  return withCaptureTempDir(async (dir) => {
    const localPath = join(dir, remotePath.split('/').pop()!)
    ensureAdbOk(
      await runner(sdk.adb, ['-s', serial, 'pull', remotePath, localPath], {
        timeoutMs: 120_000
      }),
      `${label} pull`
    )
    return readCaptureFile(localPath, label)
  })
}

export async function captureAndroidScreenshot(
  runner: AndroidCommandRunner,
  sdk: AndroidSdkPaths,
  serial: string
): Promise<Buffer> {
  const remotePath = deviceCapturePath('png')
  ensureAdbOk(
    await runner(sdk.adb, androidShellArgs(serial, ['screencap', '-p', remotePath]), {
      timeoutMs: 30_000
    }),
    'adb screencap'
  )
  try {
    return await pullCapture(runner, sdk, serial, remotePath, 'adb screencap')
  } finally {
    await runner(sdk.adb, androidShellArgs(serial, ['rm', '-f', remotePath]), { timeoutMs: 5_000 })
  }
}
