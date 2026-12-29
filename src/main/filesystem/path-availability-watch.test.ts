import type * as FsPromises from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import {
  BACKGROUND_WORKTREE_FS_PRIORITY,
  withBackgroundWorktreeFsSlot
} from '../lib/worktree-background-fs-semaphore'
import { watchForPathAvailability } from './path-availability-watch'

const looks = vi.hoisted((): Record<'took' | 'startedAt', number[]> => ({
  took: [],
  startedAt: []
}))
vi.mock('node:fs/promises', async (original) => ({
  ...(await original<typeof FsPromises>()),
  stat: async () => {
    looks.startedAt.push(Date.now())
    vi.setSystemTime(Date.now() + (looks.took.shift() ?? 0))
    throw Object.assign(new Error('missing'), { code: 'ENOENT' })
  }
}))

afterEach(() => {
  vi.useRealTimers()
  looks.startedAt = []
})

const gitScan = (ms: number): Promise<number> =>
  withBackgroundWorktreeFsSlot(
    async () => {
      const startedAt = Date.now()
      // ast-grep-ignore: test-no-real-time-wait -- fake timers, no real wait
      await new Promise((resolve) => setTimeout(resolve, ms))
      return startedAt
    },
    { priority: BACKGROUND_WORKTREE_FS_PRIORITY.background }
  )

// A returning drive or project stayed away for up to a minute after looks slowed by a busy computer.
it('looks less often only after two looks in a row that took 10 seconds', async () => {
  vi.useFakeTimers({ now: 0 })
  looks.took = [3_000, 3_000, 12_000, 12_000]
  const stop = watchForPathAvailability('/mnt/gone', () => {})
  await vi.advanceTimersByTimeAsync(90_000)
  stop()
  const pauses = looks.startedAt.slice(1).map((at, i) => at - looks.startedAt[i])
  expect(pauses[0]).toBeLessThanOrEqual(4_500)
  expect(pauses[2]).toBeLessThanOrEqual(16_000)
  expect(pauses[1]).toBeLessThanOrEqual(7_000)
  expect(pauses[3]).toBeGreaterThanOrEqual(60_000)
})

// Missing projects on a slow drive held back branch changes of healthy projects for up to 13 seconds.
it('lets a Git scan go before looks that already wait, but never keeps the looks away', async () => {
  vi.useFakeTimers({ now: 1_000_000 })
  const stopFirst = watchForPathAvailability('/mnt/first', () => {})
  await vi.advanceTimersByTimeAsync(1)
  stopFirst()
  looks.startedAt = []

  const running = [gitScan(1_000), gitScan(3_000)]
  const stops = Array.from({ length: 12 }, (_, i) =>
    watchForPathAvailability(`/mnt/gone-${i}`, () => {})
  )
  await vi.advanceTimersByTimeAsync(500)
  const late = gitScan(1_000)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(looks.startedAt).toEqual([])
  await vi.advanceTimersByTimeAsync(2_000)
  expect(await late).toBe(1_001_001)
  await Promise.all(running)

  let scanning = true
  const scanForever = async (): Promise<void> => {
    while (scanning) {
      await gitScan(1_000)
    }
  }
  const scans = Array.from({ length: 6 }, scanForever)
  await vi.advanceTimersByTimeAsync(2_000)
  looks.startedAt = []
  await vi.advanceTimersByTimeAsync(60_000)
  const looksWhileScanning = looks.startedAt.length
  scanning = false
  stops.forEach((stop) => stop())
  await vi.advanceTimersByTimeAsync(5_000)
  await Promise.all(scans)
  expect(looksWhileScanning).toBeGreaterThanOrEqual(5)
  expect(looksWhileScanning).toBeLessThanOrEqual(7)
})
