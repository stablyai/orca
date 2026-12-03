import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AndroidCommandRunner } from './android/android-command-runner'
import type { AndroidSdkPaths } from './android/android-sdk-discovery'

export type EmulatorCaptureDevice =
  | { kind: 'ios'; udid: string }
  | { kind: 'android'; udid: string; runner: AndroidCommandRunner; sdk: AndroidSdkPaths }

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
