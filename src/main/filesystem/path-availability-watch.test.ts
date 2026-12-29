import type * as FsPromises from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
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

afterEach(() => vi.useRealTimers())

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
