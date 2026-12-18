import { expect, it, vi } from 'vitest'
import { HeadlessEmulator } from './headless-emulator'
import { getLoadedHeadlessEmulator, loadHeadlessEmulator } from './headless-emulator-loader'

it('shares the first import, retries a rejection and exposes the loaded constructor synchronously', async () => {
  vi.doMock('./headless-emulator-entry', () => {
    throw new Error('emulation chunk unavailable')
  })
  try {
    const failed = loadHeadlessEmulator()
    expect(loadHeadlessEmulator()).toBe(failed)
    await expect(failed).rejects.toThrow()
    expect(getLoadedHeadlessEmulator).toThrow()
  } finally {
    vi.doUnmock('./headless-emulator-entry')
  }

  const retry = loadHeadlessEmulator()
  expect(loadHeadlessEmulator()).toBe(retry)
  expect((await retry).HeadlessEmulator).toBe(HeadlessEmulator)
  expect(getLoadedHeadlessEmulator()).toBe(HeadlessEmulator)
  expect(loadHeadlessEmulator()).toBe(retry)
})
