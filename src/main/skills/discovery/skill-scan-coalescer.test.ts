import { describe, expect, it, vi } from 'vitest'
import { SkillScanCoalescer, SkillScanShedError } from './skill-scan-coalescer'

const STALE_SCAN_WINDOW_MS = 30_000
const ABANDONED_SCAN_BOUND = 16

describe('SkillScanCoalescer forced refresh bound', () => {
  it('aborts stale in-flight scans on refresh, sheds once 16 are abandoned, and recovers when one settles', async () => {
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

    // 16 forced retries past the 30s window abandon and abort each predecessor.
    for (let i = 0; i < ABANDONED_SCAN_BOUND; i++) {
      now += STALE_SCAN_WINDOW_MS
      const retry = startHungScan(true)
      retry.catch(() => undefined)
      expect(pending[i].signal.aborted).toBe(true)
    }
    expect(pending).toHaveLength(ABANDONED_SCAN_BOUND + 1)
    expect(pending[ABANDONED_SCAN_BOUND].signal.aborted).toBe(false)

    // The 17th forced retry past the window must shed without starting another scan.
    now += STALE_SCAN_WINDOW_MS
    const shedTask = vi.fn(async () => 'never')
    await expect(
      coalescer.run('stalled-root', { ttlMs: 10_000, refresh: true }, shedTask)
    ).rejects.toBeInstanceOf(SkillScanShedError)
    expect(shedTask).not.toHaveBeenCalled()

    // Settling one abandoned scan frees a slot so a subsequent forced retry can run.
    pending[0].resolve('late-result')
    await first
    await Promise.resolve()

    const recovered = await coalescer.run(
      'stalled-root',
      { ttlMs: 10_000, refresh: true },
      async () => 'recovered'
    )
    expect(recovered).toEqual({ value: 'recovered', cached: false })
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
