import { expect, it, vi } from 'vitest'
import { listAndroidDevices } from './android-device-inventory'
import type { AndroidCommandRunner } from './android-command-runner'

vi.mock('./android-stream-lock', () => ({
  hasAndroidStreamLock: async (id: string) => id === 'busy' || id === 'shared'
}))
vi.mock('../scrcpy-video-registry', () => ({
  scrcpyVideoRegistry: { has: (id: string) => id === 'shared' }
}))

it('keeps unavailable USB devices discoverable and permits additional viewers of an owned stream', async () => {
  const lines = [
    'List of devices attached',
    'pending unauthorized',
    'gone offline',
    'busy device model:Busy',
    'shared device model:Shared'
  ]
  const runner: AndroidCommandRunner = vi.fn(async (_binary, args) => ({
    code: 0,
    stderr: '',
    stdout: args[0] === 'devices' ? lines.join('\n') : ''
  }))
  const rows = await listAndroidDevices(runner, { adb: 'adb', sdkRoot: null, emulator: null })
  expect(rows).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: 'pending',
        isAvailable: false,
        availabilityError: expect.stringContaining('USB debugging')
      }),
      expect.objectContaining({
        id: 'gone',
        isAvailable: false,
        availabilityError: expect.stringContaining('offline')
      }),
      expect.objectContaining({
        id: 'busy',
        isAvailable: false,
        availabilityError: expect.stringContaining('Another Orca instance')
      }),
      expect.objectContaining({ id: 'shared', isAvailable: true })
    ])
  )
  expect(runner).toHaveBeenCalledTimes(2)
})
