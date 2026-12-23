import { describe, expect, it, vi } from 'vitest'
import { SkillScanCoalescer, SkillScanShedError } from './skill-scan-coalescer'

const STALE_SCAN_WINDOW_MS = 30_000
const RETRY_INTERVAL_MS = 16_000
const ABANDONED_SCAN_BOUND = 16

describe('SkillScanCoalescer forced refresh bound', () => {
  it('aborts replaced scans once they age past 30s across 16s retries, sheds at 16 abandoned, and recovers when one settles', async () => {
    let now = 0
    const coalescer = new SkillScanCoalescer<string>(16, () => now)
    const pending: {
      signal: AbortSignal
      resolve: (value: string) => void
    }[] = []

    const startHungScan = (refresh: boolean): Promise<{ value: string; cached: boolean }> =>
      coalescer.run('stalled-root', { ttlMs: 10_000, refresh }, (signal) => {
        const deferred = Promise.withResolvers<string>()
        pending.push({ signal, resolve: deferred.resolve })
        return deferred.promise
      })

    // Initial scan hangs on a stalled mount.
    const first = startHungScan(false)
    first.catch(() => undefined)
    expect(pending).toHaveLength(1)

    // Retry 1 at 16s: predecessor is still < 30s old, so it stays alive while superseded.
    now += RETRY_INTERVAL_MS
    startHungScan(true).catch(() => undefined)
    expect(pending).toHaveLength(2)
    expect(pending[0].signal.aborted).toBe(false)

    // Retries 2..17 at 16s intervals: each retires the replaced scan that just crossed 30s (32s old).
    for (let i = 0; i < ABANDONED_SCAN_BOUND; i++) {
      now += RETRY_INTERVAL_MS
      startHungScan(true).catch(() => undefined)
      expect(pending[i].signal.aborted).toBe(true)
      expect(pending[i + 1].signal.aborted).toBe(false)
    }
    expect(pending).toHaveLength(ABANDONED_SCAN_BOUND + 2)

    // Retry 18 at 16s: pending[16] is now 32s old, but 16 abandoned scans are still stuck, so it sheds.
    now += RETRY_INTERVAL_MS
    const shedTask = vi.fn(async () => 'never')
    await expect(
      coalescer.run('stalled-root', { ttlMs: 10_000, refresh: true }, shedTask)
    ).rejects.toBeInstanceOf(SkillScanShedError)
    expect(shedTask).not.toHaveBeenCalled()

    // Settling one abandoned scan frees a slot so a subsequent forced retry can abandon pending[16] and run.
    pending[0].resolve('late-result')
    await first
    await Promise.resolve()

    const recovered = await coalescer.run(
      'stalled-root',
      { ttlMs: 10_000, refresh: true },
      async () => 'recovered'
    )
    expect(pending[ABANDONED_SCAN_BOUND].signal.aborted).toBe(true)
    expect(recovered).toEqual({ value: 'recovered', cached: false })
  })

  it('aborts stale in-flight scans on refresh when retried past 30s', async () => {
    let now = 0
    const coalescer = new SkillScanCoalescer<string>(16, () => now)
    let firstSignal: AbortSignal | undefined
    const first = coalescer.run('stalled-root', { ttlMs: 10_000 }, (signal) => {
      firstSignal = signal
      return new Promise<string>(() => {})
    })
    first.catch(() => undefined)

    now += STALE_SCAN_WINDOW_MS
    const refreshed = await coalescer.run(
      'stalled-root',
      { ttlMs: 10_000, refresh: true },
      async () => 'fresh'
    )
    expect(firstSignal?.aborted).toBe(true)
    expect(refreshed).toEqual({ value: 'fresh', cached: false })
  })

  it('keeps a younger in-flight scan alive on refresh while fencing its stale result from cache', async () => {
    let now = 0
    const coalescer = new SkillScanCoalescer<string>(16, () => now)
    const firstDeferred = Promise.withResolvers<string>()
    let firstSignal: AbortSignal | undefined

    const firstPromise = coalescer.run('healthy-root', { ttlMs: 10_000 }, (signal) => {
      firstSignal = signal
      return firstDeferred.promise
    })

    now += 1_000
    const refreshed = await coalescer.run(
      'healthy-root',
      { ttlMs: 10_000, refresh: true },
      async () => 'fresh'
    )
    expect(refreshed).toEqual({ value: 'fresh', cached: false })
    expect(firstSignal?.aborted).toBe(false)

    firstDeferred.resolve('stale')
    await expect(firstPromise).resolves.toEqual({ value: 'stale', cached: false })

    const cached = await coalescer.run('healthy-root', { ttlMs: 10_000 }, async () => 'unexpected')
    expect(cached).toEqual({ value: 'fresh', cached: true })
  })
})
