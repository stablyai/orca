import { randomUUID } from 'node:crypto'
import { withEmulatorCaptureFile } from '../emulator-capture-file'
import { ensureAdbOk } from './android-adb-result'
import type { AndroidCommandRunner } from './android-command-runner'
import { androidShellArgs } from './android-input-commands'
import type { AndroidSdkPaths } from './android-sdk-discovery'

// Pulled as a file: foldables print a display warning into `exec-out screencap` output.
export async function captureAndroidScreenshot(
  runner: AndroidCommandRunner,
  sdk: AndroidSdkPaths,
  serial: string
): Promise<Buffer> {
  const devicePath = `/data/local/tmp/orca-screenshot-${randomUUID()}.png`
  try {
    ensureAdbOk(
      await runner(sdk.adb, androidShellArgs(serial, ['screencap', '-p', devicePath]), {
        timeoutMs: 30_000
      }),
      'adb screencap'
    )
    return await withEmulatorCaptureFile('png', async (path) => {
      ensureAdbOk(await runner(sdk.adb, ['-s', serial, 'pull', devicePath, path]), 'adb pull')
    })
  } finally {
    await runner(sdk.adb, androidShellArgs(serial, ['rm', '-f', devicePath]), { timeoutMs: 5_000 })
  }
}
