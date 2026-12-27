import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  readWslDistroRegistrations,
  type WslDistroRegistration
} from '../../../wsl/discovery/wsl-distro-registry-id'
import { distroKeptStopped } from './worktree-stopped-distro'

vi.mock('../../../wsl/filesystem/wsl-unc-access-gate', () => ({
  blockedWslDistroForPath: async () => ({ distro: 'Work', state: 'stopped' }),
  wslDistroForPath: () => 'Work'
}))
vi.mock('../../../wsl/discovery/wsl-distro-registry-id', () => ({
  readWslDistroRegistrations: vi.fn()
}))

const readRegistry = vi.mocked(readWslDistroRegistrations)
const other: WslDistroRegistration = { id: 'other', distro: 'Other', version: 2 }
const work: WslDistroRegistration = { id: 'work', distro: 'Work', version: 2 }

function checkFolders(count: number) {
  return Promise.all(
    Array.from({ length: count }, (_, index) =>
      distroKeptStopped(`\\\\wsl.localhost\\Work\\worktrees\\${index}`)
    )
  )
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'performance'] })
})

afterEach(() => {
  vi.useRealTimers()
})

it('does not start a distro that was imported again after the registry was cached', async () => {
  readRegistry.mockResolvedValue([other])
  expect(await distroKeptStopped('\\\\wsl.localhost\\Work\\worktrees\\0')).toBeNull()
  expect(readRegistry).toHaveBeenCalledTimes(1)

  vi.advanceTimersByTime(30_000)
  expect(await checkFolders(50)).toEqual(Array(50).fill(null))
  expect(readRegistry).toHaveBeenCalledTimes(2)

  vi.advanceTimersByTime(2_000)
  readRegistry.mockResolvedValue([other, work])
  expect(await checkFolders(50)).toEqual(Array(50).fill('Work'))
  expect(readRegistry).toHaveBeenCalledTimes(3)

  // Nothing is cached as gone any more, so the next checks read nothing.
  vi.advanceTimersByTime(30_000)
  expect(await checkFolders(50)).toEqual(Array(50).fill('Work'))
  expect(readRegistry).toHaveBeenCalledTimes(3)
})

it('does not start a distro that was imported again before the clock was set back', async () => {
  vi.advanceTimersByTime(600_000) // Past what the test above cached.
  readRegistry.mockResolvedValue([other])
  expect(await checkFolders(1)).toEqual([null])

  vi.advanceTimersByTime(30_000)
  vi.setSystemTime(Date.now() - 600_000)
  readRegistry.mockResolvedValue([other, work])
  expect(await checkFolders(50)).toEqual(Array(50).fill('Work'))
})
