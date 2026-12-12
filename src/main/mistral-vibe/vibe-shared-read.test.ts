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
