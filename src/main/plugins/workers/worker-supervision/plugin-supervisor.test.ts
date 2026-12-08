import { afterEach, describe, expect, it, vi } from 'vitest'
import { PluginSupervisor } from './plugin-supervisor'

describe('PluginSupervisor.markExited', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('ages out crashes hours apart but still marks a rapid crash loop errored', () => {
    vi.useFakeTimers()
    const supervisor = new PluginSupervisor()
    supervisor.markRunning('p', { resetRestarts: true })
    for (let crash = 0; crash < 4; crash++) {
      vi.advanceTimersByTime(60 * 60_000)
      expect(supervisor.markExited('p', { crashed: true })).toEqual({
        restart: true,
        delayMs: 500,
        attempt: 1
      })
      supervisor.markRunning('p')
    }

    for (const [attempt, delayMs] of [
      [2, 2000],
      [3, 5000]
    ]) {
      vi.advanceTimersByTime(1000)
      expect(supervisor.markExited('p', { crashed: true })).toEqual({
        restart: true,
        delayMs,
        attempt
      })
      supervisor.markRunning('p')
    }
    vi.advanceTimersByTime(1000)
    expect(supervisor.markExited('p', { crashed: true })).toEqual({
      restart: false,
      state: 'errored'
    })
  })
})
