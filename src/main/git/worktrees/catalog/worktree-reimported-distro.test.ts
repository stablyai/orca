import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import {
  isWslDistroKnownUnregistered,
  readWslDistroRegistrationsShared
} from '../../../wsl/discovery/wsl-distro-registration-check'
import {
  readWslDistroRegistrations,
  type WslDistroRegistration
} from '../../../wsl/discovery/wsl-distro-registry-id'
import { distroKeptStopped } from './worktree-stopped-distro'

vi.mock('../../../wsl/filesystem/wsl-unc-access-gate', () => ({
  blockedWslDistroForPath: async (path: string) => ({
    distro: path.split('\\')[3],
    state: 'stopped'
  }),
  wslDistroForPath: (path: string) => path.split('\\')[3]
}))
vi.mock('../../../wsl/discovery/wsl-distro-registry-id', () => ({
  readWslDistroRegistrations: vi.fn()
}))

const readRegistry = vi.mocked(readWslDistroRegistrations)
const other: WslDistroRegistration = { id: 'other', distro: 'Other', version: 2 }
const work: WslDistroRegistration = { id: 'work', distro: 'Work', version: 2 }

function checkFolders(distro: string, count: number) {
  return Promise.all(
    Array.from({ length: count }, (_, index) =>
      distroKeptStopped(`\\\\wsl.localhost\\${distro}\\worktrees\\${index}`)
    )
  )
}

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date', 'performance'] })
})

beforeEach(() => {
  vi.advanceTimersByTime(600_000) // Past what the test before cached.
  readRegistry.mockReset()
})

afterAll(() => {
  vi.useRealTimers()
})

it('does not start a distro that was imported again after the registry was cached', async () => {
  readRegistry.mockResolvedValue([other])
  expect(await checkFolders('Work', 50)).toEqual(Array(50).fill(null))
  expect(readRegistry).toHaveBeenCalledTimes(1)

  vi.advanceTimersByTime(2_000)
  readRegistry.mockResolvedValue([other, work])
  expect(await checkFolders('Work', 50)).toEqual(Array(50).fill('Work'))
  expect(readRegistry).toHaveBeenCalledTimes(2)

  vi.advanceTimersByTime(2_000)
  readRegistry.mockRejectedValue(new Error('reg.exe failed'))
  expect(await checkFolders('Work', 50)).toEqual(Array(50).fill('Work'))
})

it('keeps what the second read saw from every other reader', async () => {
  readRegistry.mockResolvedValue([other, work])
  expect(await isWslDistroKnownUnregistered('Work')).toBe(false)

  // Work is away for a moment while a folder of a removed distro is checked.
  vi.advanceTimersByTime(10_000)
  readRegistry.mockResolvedValue([other])
  expect(await checkFolders('Removed', 1)).toEqual([null])
  expect(readRegistry).toHaveBeenCalledTimes(2)
  expect(await isWslDistroKnownUnregistered('Work')).toBe(false)

  // The shared read still ends 15 seconds after it began.
  vi.advanceTimersByTime(5_000)
  await isWslDistroKnownUnregistered('Work')
  expect(readRegistry).toHaveBeenCalledTimes(3)
})

it('does not reuse a shared read from before the clock was set back', async () => {
  readRegistry.mockResolvedValue([other])
  await readWslDistroRegistrationsShared()

  vi.setSystemTime(Date.now() - 600_000)
  readRegistry.mockResolvedValue([other, work])
  expect(await readWslDistroRegistrationsShared()).toEqual([other, work])
})
