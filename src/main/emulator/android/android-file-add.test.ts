import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { AndroidEmulatorBackend } from '../backends/android-emulator-backend'
import { addFileToAndroid } from './android-file-add'
import type { AndroidCommandRunner } from './android-command-runner'

const sdk = { sdkRoot: '/sdk', adb: 'adb', emulator: 'emulator', avdManager: null }
let dir: string
let file: string

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'orca-android-add-'))
  file = join(dir, 'Report.pdf')
  await writeFile(file, 'x')
})
afterAll(() => rm(dir, { recursive: true, force: true }))

// `adb push` overwrites silently, so the listing is all that protects a file already on the device.
function deviceWith(listing: { stdout: string; stderr: string; code: number }) {
  const pushed: string[] = []
  const runner: AndroidCommandRunner = async (_binary, args) => {
    if (args.includes('ls')) {
      return listing
    }
    if (args.includes('push')) {
      pushed.push(args.at(-1) ?? '')
    }
    return { stdout: '', stderr: '', code: 0 }
  }
  return { runner, pushed }
}

it('saves beside a file of the same name, whatever its case', async () => {
  const device = deviceWith({ stdout: 'report.pdf\nreport copy.pdf\n', stderr: '', code: 0 })
  await addFileToAndroid(device.runner, sdk, 'emulator-1', file)
  expect(device.pushed).toEqual(['/sdcard/Download/Report copy 2.pdf'])
})

it('pushes nothing when the folder cannot be listed', async () => {
  const device = deviceWith({ stdout: '', stderr: 'error: device offline', code: 1 })
  await expect(addFileToAndroid(device.runner, sdk, 'emulator-1', file)).rejects.toThrow()
  expect(device.pushed).toEqual([])
})

it('treats a decomposed accented name as the same file', async () => {
  const accented = join(dir, 'Resume\u0301.pdf')
  await writeFile(accented, 'x')
  const device = deviceWith({ stdout: 'Resum\u00e9.pdf\n', stderr: '', code: 0 })
  await addFileToAndroid(device.runner, sdk, 'emulator-1', accented)
  expect(device.pushed).toEqual(['/sdcard/Download/Resume\u0301 copy.pdf'])
})

it('gives overlapping adds of one file name different names', async () => {
  const onDevice: string[] = []
  const runner: AndroidCommandRunner = async (_binary, args) => {
    if (args.includes('push')) {
      // Slow enough that an unqueued second add lists the folder first.
      for (let read = 0; read < 20; read++) {
        await stat(file)
      }
      onDevice.push(basename(args.at(-1) ?? ''))
    }
    const stdout = args.includes('devices')
      ? 'List of devices attached\nemulator-1\tdevice\n'
      : args.includes('ls')
        ? onDevice.join('\n')
        : ''
    return { stdout, stderr: '', code: 0 }
  }
  const backend = new AndroidEmulatorBackend({ runner, sdk })
  await Promise.all([backend.addFile('emulator-1', file), backend.addFile('emulator-1', file)])
  expect(onDevice).toEqual(['Report.pdf', 'Report copy.pdf'])
})
