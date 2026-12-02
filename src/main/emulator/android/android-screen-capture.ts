import { join } from 'node:path'
import { EmulatorError } from '../emulator-errors'
import {
  readCaptureFile,
  withCaptureTempDir,
  type EmulatorScreenRecording
} from '../emulator-screen-capture'
import type { AndroidCommandRunner } from './android-command-runner'
import type { AndroidSdkPaths } from './android-sdk-discovery'
import { ensureAdbOk } from './android-adb-result'
import { androidShellArgs } from './android-input-commands'

const SCREENRECORD_START_GRACE_MS = 800
const SCREENRECORD_STOP_TIMEOUT_MS = 10_000
// screenrecord keeps writing the moov atom briefly after its process exits.
const SCREENRECORD_FINALIZE_DELAY_MS = 500

function deviceCapturePath(extension: string): string {
  return `/sdcard/orca-capture-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${extension}`
}

async function pullAndDelete(
  runner: AndroidCommandRunner,
  sdk: AndroidSdkPaths,
  serial: string,
  remotePath: string,
  label: string
): Promise<Buffer> {
  try {
    return await withCaptureTempDir(async (dir) => {
      const localPath = join(dir, remotePath.split('/').pop()!)
      ensureAdbOk(
        await runner(sdk.adb, ['-s', serial, 'pull', remotePath, localPath], {
          timeoutMs: 120_000
        }),
        `${label} pull`
      )
      return readCaptureFile(localPath, label)
    })
  } finally {
    await runner(sdk.adb, androidShellArgs(serial, ['rm', '-f', remotePath]), {
      timeoutMs: 5_000
    })
  }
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
  return pullAndDelete(runner, sdk, serial, remotePath, 'adb screencap')
}

export async function startAndroidScreenRecording(
  runner: AndroidCommandRunner,
  sdk: AndroidSdkPaths,
  serial: string,
  sleep: (ms: number) => Promise<void>
): Promise<EmulatorScreenRecording> {
  const remotePath = deviceCapturePath('mp4')
  // No timeout: screenrecord runs until stopped or its own time limit ends it.
  const recorder = runner(sdk.adb, androidShellArgs(serial, ['screenrecord', remotePath]), {
    timeoutMs: 0
  })
  const early = await Promise.race([
    recorder.then((result) => result),
    sleep(SCREENRECORD_START_GRACE_MS).then(() => null)
  ])
  if (early) {
    throw new EmulatorError(
      'emulator_error',
      `adb screenrecord exited (${early.code}): ${(early.stderr || early.stdout).trim() || 'no output'}`
    )
  }
  const ended = recorder.then(() => undefined)
  const finish = async (): Promise<void> => {
    // Interrupting the local adb does not stop the device process; signal it on the device.
    await runner(sdk.adb, androidShellArgs(serial, ['pkill', '-INT', 'screenrecord']), {
      timeoutMs: 5_000
    })
    await Promise.race([ended, sleep(SCREENRECORD_STOP_TIMEOUT_MS)])
    await sleep(SCREENRECORD_FINALIZE_DELAY_MS)
  }
  return {
    startedAt: Date.now(),
    ended,
    stop: async () => {
      await finish()
      return pullAndDelete(runner, sdk, serial, remotePath, 'adb screenrecord')
    },
    discard: async () => {
      await finish()
      await runner(sdk.adb, androidShellArgs(serial, ['rm', '-f', remotePath]), {
        timeoutMs: 5_000
      })
    }
  }
}
