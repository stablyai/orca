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

async function removeDeviceFiles(
  runner: AndroidCommandRunner,
  sdk: AndroidSdkPaths,
  serial: string,
  remotePaths: readonly string[]
): Promise<void> {
  await runner(sdk.adb, androidShellArgs(serial, ['rm', '-f', ...remotePaths]), {
    timeoutMs: 5_000
  })
}

async function pullAndDelete(
  runner: AndroidCommandRunner,
  sdk: AndroidSdkPaths,
  serial: string,
  remotePath: string,
  label: string
): Promise<Buffer> {
  try {
    return await pullCapture(runner, sdk, serial, remotePath, label)
  } finally {
    await removeDeviceFiles(runner, sdk, serial, [remotePath])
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
  const pidPath = `${remotePath}.pid`
  // The shell records its pid and execs into screenrecord, so stop can signal only this recorder
  // and leave recordings started outside Orca alone.
  const recorder = runner(
    sdk.adb,
    androidShellArgs(serial, [`echo $$ > ${pidPath}; exec screenrecord ${remotePath}`]),
    // No timeout: screenrecord runs until stopped or its own time limit ends it.
    { timeoutMs: 0 }
  )
  const early = await Promise.race([
    recorder.then((result) => result),
    sleep(SCREENRECORD_START_GRACE_MS).then(() => null)
  ])
  if (early) {
    await removeDeviceFiles(runner, sdk, serial, [remotePath, pidPath])
    throw new EmulatorError(
      'emulator_error',
      `adb screenrecord exited (${early.code}): ${(early.stderr || early.stdout).trim() || 'no output'}`
    )
  }
  let exited = false
  const ended = recorder.then(() => {
    exited = true
  })
  let finalized = false
  const finish = async (): Promise<boolean> => {
    if (finalized) {
      return true
    }
    if (!exited) {
      // Interrupting the local adb does not stop the device process; signal it on the device.
      await runner(sdk.adb, androidShellArgs(serial, [`kill -INT $(cat ${pidPath})`]), {
        timeoutMs: 5_000
      })
    }
    const stopped = await Promise.race([
      ended.then(() => true),
      sleep(SCREENRECORD_STOP_TIMEOUT_MS).then(() => false)
    ])
    if (stopped) {
      await sleep(SCREENRECORD_FINALIZE_DELAY_MS)
      finalized = true
    }
    return stopped
  }
  return {
    startedAt: Date.now(),
    ended,
    stop: async () => {
      if (!(await finish())) {
        // Pulling now would return a movie without its moov atom, which does not play.
        throw new EmulatorError('emulator_error', 'adb screenrecord did not stop in time.')
      }
      // Keep the device file on a failed pull so a retried stop can still collect it.
      const bytes = await pullCapture(runner, sdk, serial, remotePath, 'adb screenrecord')
      await removeDeviceFiles(runner, sdk, serial, [remotePath, pidPath])
      return bytes
    },
    discard: async () => {
      await finish()
      await removeDeviceFiles(runner, sdk, serial, [remotePath, pidPath])
    }
  }
}
