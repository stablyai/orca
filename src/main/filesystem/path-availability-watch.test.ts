import type * as FsPromises from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { watchForPathAvailability } from './path-availability-watch'

const looks = vi.hoisted(() => ({ took: [] as number[], startedAt: [] as number[] }))
vi.mock('node:fs/promises', async (original) => ({
  ...(await original<typeof FsPromises>()),
  stat: async () => {
    looks.startedAt.push(Date.now())
    await new Promise((resolve) => setTimeout(resolve, looks.took.shift() ?? 0))
    throw Object.assign(new Error('missing'), { code: 'ENOENT' })
  }
}))

afterEach(() => vi.useRealTimers())

// A returning drive or project stayed away for a minute after one look that was slow by accident.
it('looks less often only after two slow looks in a row', async () => {
  vi.useFakeTimers({ now: 0 })
  looks.took = [3_000, 0, 3_000, 3_000]
  const stop = watchForPathAvailability('/mnt/gone', () => {})
  await vi.advanceTimersByTimeAsync(50_000)
  stop()
  const pauses = looks.startedAt.slice(1).map((at, i) => at - looks.startedAt[i])
  expect(pauses[0]).toBeLessThanOrEqual(4_500)
  expect(pauses[2]).toBeLessThanOrEqual(4_500)
  expect(pauses[3]).toBeGreaterThanOrEqual(30_000)
})
