import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AndroidCommandRunner } from './android/android-command-runner'
import type { AndroidSdkPaths } from './android/android-sdk-discovery'

export type EmulatorCaptureDevice =
  | { kind: 'ios'; udid: string }
  | {
      kind: 'android'
      udid: string
      runner: AndroidCommandRunner
      sdk: AndroidSdkPaths
      sleep: (ms: number) => Promise<void>
    }

/** A recording in progress on the host; `stop` finalizes it and returns the movie bytes. */
export type EmulatorScreenRecording = {
  readonly startedAt: number
  /** Resolves when the recorder process exits, on its own or because it was stopped. */
  readonly ended: Promise<void>
  /**
   * Finalizes the recorder and returns the movie. The source file is deleted only after it is
   * read, so a failed stop can be retried; callers must not run two stops at once.
   */
  stop(): Promise<Buffer>
  /** Ends the recorder and drops its output; used when the session goes away. */
  discard(): Promise<void>
}

// Captures land in a private temp folder and are read back, so remote hosts can return bytes.
export async function withCaptureTempDir<T>(run: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-emulator-capture-'))
  try {
    return await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

export async function readCaptureFile(path: string, label: string): Promise<Buffer> {
  const bytes = await readFile(path)
  if (bytes.length === 0) {
    throw new Error(`${label} produced an empty file`)
  }
  return bytes
}
