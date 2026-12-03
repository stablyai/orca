import { resolve } from 'node:path'
import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { watchForPathAvailability } from './path-availability-watch'

const { close, stat, watch } = vi.hoisted(() => ({ close: vi.fn(), stat: vi.fn(), watch: vi.fn() }))
vi.mock('node:fs', async (original) => ({ ...(await original<object>()), watch }))
vi.mock('node:fs/promises', async (original) => ({ ...(await original<object>()), stat }))

afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

it.each([12, 120])(
  'bounds idle probes and closes the shared parent watch for %i paths',
  async (count) => {
    vi.useFakeTimers()
    const parent = resolve('unavailable-paths')
    const ready = vi.fn()
    watch.mockImplementation(() => Object.assign(new EventEmitter(), { close }))
    stat.mockImplementation(async (path: string) => {
      if (path === parent) {
        return { isDirectory: () => true }
      }
      throw Object.assign(new Error('offline'), { code: 'ENOENT' })
    })
    const stop = Array.from({ length: count }, (_, i) =>
      watchForPathAvailability(resolve(parent, `worktree-${i}`), ready)
    )
    try {
      await vi.advanceTimersByTimeAsync(30_000)
      // Seven batches including the initial probe, at most eight unavailable leaves per batch.
      const leaves = stat.mock.calls.filter(([path]) => path !== parent)
      expect(leaves.length).toBeLessThanOrEqual(56)
      expect(leaves.length).toBeGreaterThanOrEqual(8)
      expect(watch).toHaveBeenCalledTimes(1)
      expect(ready).not.toHaveBeenCalled()
    } finally {
      stop.forEach((dispose) => dispose())
    }
    expect(close).toHaveBeenCalledTimes(1)
    const settledProbes = stat.mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(stat.mock.calls).toHaveLength(settledProbes)
  }
)

it('admits a successor when eight canceled owners leave unsettled stats', async () => {
  vi.useFakeTimers()
  const parent = resolve('unavailable-paths')
  const successor = resolve(parent, 'ready')
  const abandoned: (() => void)[] = []
  const ready = vi.fn()
  watch.mockImplementation(() => Object.assign(new EventEmitter(), { close }))
  stat.mockImplementation(async (path: string) => {
    if (path === parent || path === successor) {
      return { isDirectory: () => true }
    }
    return new Promise((settle) => abandoned.push(() => settle({ isDirectory: () => true })))
  })
  const stop = Array.from({ length: 8 }, (_, i) =>
    watchForPathAvailability(resolve(parent, `offline-${i}`), ready)
  )
  let stopSuccessor: (() => void) | undefined
  try {
    await vi.advanceTimersByTimeAsync(16_000)
    expect(abandoned).toHaveLength(8)
    stop.forEach((dispose) => dispose())
    stopSuccessor = watchForPathAvailability(successor, ready)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(ready).toHaveBeenCalledTimes(1)
    expect(abandoned).toHaveLength(8)
  } finally {
    stop.forEach((dispose) => dispose())
    stopSuccessor?.()
    abandoned.forEach((settle) => settle())
    await vi.advanceTimersByTimeAsync(0)
  }
})
