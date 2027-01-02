import { expect, it } from 'vitest'
import { createVibeSharedRead } from './vibe-shared-read'

it('keeps one scan from cancelling, stalling or poisoning the read another scan shares', async () => {
  const reads: { signal: AbortSignal; settle: (cacheable: boolean) => void; fail: () => void }[] =
    []
  const shared = createVibeSharedRead<number>({
    read: (_key, signal) =>
      new Promise((resolve, reject) => {
        const value = reads.length + 1
        reads.push({
          signal,
          settle: (cacheable) => resolve({ value, cacheable }),
          fail: () => reject(new Error('read failed'))
        })
      }),
    isFresh: () => true
  })
  const cancelled = new Error('first scan cancelled')
  const first = new AbortController()
  const second = new AbortController()

  const firstWait = shared.get('store', first.signal)
  const secondWait = shared.get('store', second.signal)
  first.abort(cancelled)
  // The cancelled scan stops waiting at once; the read goes on for the scan that still needs it.
  await expect(firstWait).rejects.toBe(cancelled)
  expect([reads.length, reads[0].signal.aborted]).toEqual([1, false])
  reads[0].settle(false)
  await expect(secondWait).resolves.toBe(1)

  // A fallback result answered only the scans that were waiting for it.
  const abandoned = shared.get('store', second.signal)
  second.abort(cancelled)
  await expect(abandoned).rejects.toBe(cancelled)
  // With no scan left, the read is stopped and cannot answer a later one.
  expect([reads.length, reads[1].signal.aborted]).toEqual([2, true])

  const third = shared.get('store')
  reads[1].fail()
  reads[2].settle(true)
  await expect(third).resolves.toBe(3)
  // The abandoned read's late failure did not evict its replacement.
  await expect(shared.get('store')).resolves.toBe(3)
  expect(reads.length).toBe(3)
})

it('answers a freshness check only with a value that is still fresh for a caller still waiting', async () => {
  let reads = 0
  const checks: ((fresh: boolean) => void)[] = []
  const stale = new Set<number>()
  const shared = createVibeSharedRead<number>({
    read: async () => ({ value: ++reads, cacheable: true }),
    isFresh: (_key, value) =>
      value === 1 ? new Promise<boolean>((resolve) => checks.push(resolve)) : !stale.has(value)
  })
  await shared.get('store')

  const cancelled = new Error('scan cancelled')
  const aborted = new AbortController()
  const abandoned = shared.get('store', aborted.signal)
  await Promise.resolve()
  aborted.abort(cancelled)
  checks.shift()?.(true)
  await expect(abandoned).rejects.toBe(cancelled)

  const slow = shared.get('store')
  const replacing = shared.get('store')
  await Promise.resolve()
  checks.pop()?.(false)
  await expect(replacing).resolves.toBe(2)
  // The replacement expired while the first check was still out: it is checked, not adopted.
  stale.add(2)
  checks.shift()?.(false)
  await expect(slow).resolves.toBe(3)
  expect(reads).toBe(3)
})
