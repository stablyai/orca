import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { MuseWeeklyExpiry } from './service-muse-usage-fetch'
import { MAX_POLL_MS } from './service-types'

const START = 1_700_000_000_000

function makeKeptMuseReading(resetsAt: number): ProviderRateLimits {
  return {
    provider: 'muse',
    session: null,
    weekly: {
      usedPercent: 42,
      windowMinutes: 10080,
      resetsAt,
      resetDescription: null
    },
    updatedAt: START,
    error: null,
    status: 'error',
    usageMetadata: { failureKind: 'usage-not-reported' }
  }
}

describe('MuseWeeklyExpiry', () => {
  it('clamps delays beyond MAX_POLL_MS and re-arms until resetsAt', () => {
    vi.useFakeTimers()
    vi.setSystemTime(START)
    onTestFinished(() => vi.useRealTimers())

    const watcher = new MuseWeeklyExpiry()
    const onExpired = vi.fn()
    const resetsAt = START + MAX_POLL_MS + 5_000

    watcher.watch(makeKeptMuseReading(resetsAt), onExpired)

    vi.advanceTimersByTime(1)
    expect(onExpired).not.toHaveBeenCalled()

    vi.advanceTimersByTime(MAX_POLL_MS - 1)
    expect(onExpired).not.toHaveBeenCalled()

    vi.advanceTimersByTime(4_999)
    expect(onExpired).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1)
    expect(onExpired).toHaveBeenCalledTimes(1)
  })

  it('fires once at resetsAt when the delay fits within MAX_POLL_MS', () => {
    vi.useFakeTimers()
    vi.setSystemTime(START)
    onTestFinished(() => vi.useRealTimers())

    const watcher = new MuseWeeklyExpiry()
    const onExpired = vi.fn()

    watcher.watch(makeKeptMuseReading(START + 60_000), onExpired)

    vi.advanceTimersByTime(59_999)
    expect(onExpired).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1)
    expect(onExpired).toHaveBeenCalledTimes(1)
  })

  it('cancels a pending timer when stop is called', () => {
    vi.useFakeTimers()
    vi.setSystemTime(START)
    onTestFinished(() => vi.useRealTimers())

    const watcher = new MuseWeeklyExpiry()
    const onExpired = vi.fn()

    watcher.watch(makeKeptMuseReading(START + MAX_POLL_MS + 5_000), onExpired)
    watcher.stop()

    vi.advanceTimersByTime(MAX_POLL_MS + 10_000)
    expect(onExpired).not.toHaveBeenCalled()
  })

  it('ignores repeated watch calls for the same reading reference', () => {
    vi.useFakeTimers()
    vi.setSystemTime(START)
    onTestFinished(() => vi.useRealTimers())

    const watcher = new MuseWeeklyExpiry()
    const onExpired = vi.fn()
    const reading = makeKeptMuseReading(START + 60_000)

    watcher.watch(reading, onExpired)
    vi.advanceTimersByTime(30_000)
    watcher.watch(reading, onExpired)

    vi.advanceTimersByTime(30_000)
    expect(onExpired).toHaveBeenCalledTimes(1)
  })
})
