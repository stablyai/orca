import { afterEach, describe, expect, it, vi } from 'vitest'
import { createReconnectMonitor } from './reconnect'

afterEach(() => vi.useRealTimers())

describe('createReconnectMonitor', () => {
  it('backs off up to the cap while offline and returns to the steady beat', async () => {
    vi.useFakeTimers()
    let down = true
    const probedAt: number[] = []
    const started = Date.now()
    const monitor = createReconnectMonitor({
      probe: async () => {
        probedAt.push(Date.now() - started)
        return down
      },
      offline: (isDown) => (isDown ? ['postgres'] : [])
    })
    void monitor.check()
    void monitor.check()
    await vi.advanceTimersByTimeAsync(19_000)
    expect(probedAt).toEqual([0, 1000, 3000, 7000, 13_000, 19_000])

    down = false
    await vi.advanceTimersByTimeAsync(6000)
    expect(monitor.offline()).toEqual([])
    await vi.advanceTimersByTimeAsync(15_000)
    expect(probedAt.slice(6)).toEqual([25_000, 40_000])
    monitor.stop()
  })
})
