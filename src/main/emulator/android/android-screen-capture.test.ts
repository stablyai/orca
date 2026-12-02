import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AndroidCommandResult, AndroidCommandRunner } from './android-command-runner'
import type { AndroidSdkPaths } from './android-sdk-discovery'
import { startAndroidScreenRecording } from './android-screen-capture'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the recorder only reads the adb path.
const sdk = { adb: 'adb' } as AndroidSdkPaths
const ok: AndroidCommandResult = { stdout: '', stderr: '', code: 0 }

/** A fake device whose screenrecord exits when signalled, unless `ignoresSignal`. */
function fakeDevice(options: { ignoresSignal?: boolean; failPulls?: number } = {}) {
  const commands: string[] = []
  let endRecorder = (): void => {}
  let failPulls = options.failPulls ?? 0
  const runner: AndroidCommandRunner = async (_binary, args) => {
    const command = args.slice(2).join(' ')
    commands.push(command)
    if (command.includes('exec screenrecord')) {
      return new Promise((resolve) => {
        endRecorder = () => resolve(ok)
      })
    }
    if (command.startsWith('shell kill -INT') && !options.ignoresSignal) {
      endRecorder()
    }
    if (command.startsWith('pull')) {
      if (failPulls > 0) {
        failPulls -= 1
        return { stdout: '', stderr: 'device offline', code: 1 }
      }
      const localPath = args.at(-1)!
      await mkdir(dirname(localPath), { recursive: true })
      await writeFile(localPath, 'movie')
    }
    return ok
  }
  return { runner, commands, endRecorder: () => endRecorder() }
}

// The start grace and the finalize delay pass at once; the stop timeout passes only when `stuck`.
function fakeSleep(stuck: boolean) {
  return (ms: number): Promise<void> =>
    ms >= 10_000 && !stuck ? new Promise<void>(() => {}) : Promise.resolve()
}

describe('startAndroidScreenRecording', () => {
  it('signals only the recorder it started and removes the device file after the pull', async () => {
    const device = fakeDevice()
    const recording = await startAndroidScreenRecording(device.runner, sdk, 'emu', fakeSleep(false))

    await expect(recording.stop()).resolves.toEqual(Buffer.from('movie'))
    const kill = device.commands.find((command) => command.includes('kill'))
    expect(kill).toMatch(/^shell kill -INT \$\(cat \/sdcard\/orca-capture-.*\.mp4\.pid\)$/)
    expect(device.commands.some((command) => command.includes('pkill'))).toBe(false)
    expect(device.commands.at(-1)).toMatch(/^shell rm -f .*\.mp4 .*\.mp4\.pid$/)
  })

  it('fails the stop when screenrecord does not exit, instead of pulling a broken movie', async () => {
    const device = fakeDevice({ ignoresSignal: true })
    const recording = await startAndroidScreenRecording(device.runner, sdk, 'emu', fakeSleep(true))

    await expect(recording.stop()).rejects.toThrow('did not stop in time')
    expect(device.commands.some((command) => command.startsWith('pull'))).toBe(false)
  })

  it('keeps the device file after a failed pull so a retry can save it', async () => {
    const device = fakeDevice({ failPulls: 1 })
    const recording = await startAndroidScreenRecording(device.runner, sdk, 'emu', fakeSleep(false))

    await expect(recording.stop()).rejects.toThrow()
    expect(device.commands.some((command) => command.startsWith('shell rm'))).toBe(false)
    await expect(recording.stop()).resolves.toEqual(Buffer.from('movie'))
    expect(device.commands.filter((command) => command.includes('kill'))).toHaveLength(1)
  })

  it('collects a recording that ended on its own without signalling the device', async () => {
    const device = fakeDevice()
    const recording = await startAndroidScreenRecording(device.runner, sdk, 'emu', fakeSleep(false))
    device.endRecorder()
    await recording.ended

    await expect(recording.stop()).resolves.toEqual(Buffer.from('movie'))
    expect(device.commands.some((command) => command.includes('kill'))).toBe(false)
  })
})
