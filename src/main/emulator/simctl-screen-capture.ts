import { runProcess, spawnProcess } from '@orca/process-host'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChildProcess } from 'node:child_process'
import { EmulatorError } from './emulator-errors'
import {
  readCaptureFile,
  withCaptureTempDir,
  type EmulatorScreenRecording
} from './emulator-screen-capture'

const RECORDING_START_TIMEOUT_MS = 10_000
const RECORDING_FINALIZE_TIMEOUT_MS = 20_000

export async function captureSimulatorScreenshot(udid: string): Promise<Buffer> {
  return withCaptureTempDir(async (dir) => {
    const path = join(dir, 'screenshot.png')
    const result = await runProcess({
      program: 'xcrun',
      args: ['simctl', 'io', udid, 'screenshot', '--type=png', path],
      timeoutMs: 30_000
    })
    if (result.code !== 0) {
      throw new EmulatorError(
        'emulator_error',
        `simctl screenshot failed: ${result.stderr.trim() || `exit ${result.code}`}`
      )
    }
    return readCaptureFile(path, 'simctl screenshot')
  })
}

/** Resolves false when the process had to be killed, which leaves the movie unfinalized. */
function waitForExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve(true)
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      resolve(false)
    }, timeoutMs)
    child.once('exit', () => {
      clearTimeout(timer)
      resolve(true)
    })
  })
}

export async function startSimulatorScreenRecording(
  udid: string
): Promise<EmulatorScreenRecording> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-emulator-capture-'))
  const path = join(dir, 'recording.mp4')
  // runProcess stops with a tree kill; simctl finalizes the movie only on SIGINT.
  const child = spawnProcess({
    program: 'xcrun',
    args: ['simctl', 'io', udid, 'recordVideo', '--codec=h264', '--force', path],
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const ended = new Promise<void>((resolve) => child.once('exit', () => resolve()))
  try {
    await new Promise<void>((resolve, reject) => {
      let output = ''
      const onData = (chunk: Buffer): void => {
        output += chunk.toString()
        if (/Recording started/i.test(output)) {
          clearTimeout(timer)
          resolve()
        }
      }
      // Older simctl builds print nothing; a recorder still alive by then is recording.
      const timer = setTimeout(resolve, RECORDING_START_TIMEOUT_MS)
      child.stdout?.on('data', onData)
      child.stderr?.on('data', onData)
      child.once('error', (error) => {
        clearTimeout(timer)
        reject(new EmulatorError('emulator_error', `simctl recordVideo failed: ${error.message}`))
      })
      child.once('exit', (code) => {
        clearTimeout(timer)
        reject(
          new EmulatorError(
            'emulator_error',
            `simctl recordVideo exited (${code}): ${output.trim() || 'no output'}`
          )
        )
      })
    })
  } catch (error) {
    await rm(dir, { recursive: true, force: true })
    throw error
  }

  // Memoized: a retried stop must not re-signal the recorder or forget that it was killed.
  let finishing: Promise<boolean> | null = null
  const finish = (): Promise<boolean> => {
    finishing ??= (async () => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGINT')
      }
      return waitForExit(child, RECORDING_FINALIZE_TIMEOUT_MS)
    })()
    return finishing
  }
  return {
    startedAt: Date.now(),
    ended,
    stop: async () => {
      if (!(await finish())) {
        throw new EmulatorError(
          'emulator_error',
          'simctl recordVideo did not finish saving the recording in time.'
        )
      }
      // Keep the movie on a failed read so a retried stop can still collect it.
      const bytes = await readCaptureFile(path, 'simctl recordVideo')
      await rm(dir, { recursive: true, force: true })
      return bytes
    },
    discard: async () => {
      await finish()
      await rm(dir, { recursive: true, force: true })
    }
  }
}
