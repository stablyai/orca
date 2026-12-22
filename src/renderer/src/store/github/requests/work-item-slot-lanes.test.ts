import { afterEach, expect, it, vi } from 'vitest'
import {
  acquireProviderRequestSlot,
  acquireWorkItemSlot,
  releaseProviderRequestSlot
} from './request-coordination'

afterEach(() => vi.useRealTimers())

it('hung remote reads never block local ones, and a cancellable search never skips the queue', async () => {
  vi.useFakeTimers()
  for (let i = 0; i < 8; i += 1) {
    await acquireProviderRequestSlot()
  }
  const started: string[] = []
  const read = (name: string, slot: Promise<() => void>) =>
    slot.then((release) => {
      started.push(name)
      release()
    })
  const reads = [
    read('remote', acquireWorkItemSlot({ kind: 'environment' })),
    read('typeahead', acquireWorkItemSlot({ kind: 'local' }, new AbortController().signal)),
    read('local', acquireWorkItemSlot({ kind: 'local' }))
  ]
  await vi.advanceTimersByTimeAsync(0)
  expect(started).toEqual(['local'])

  for (let i = 0; i < 8; i += 1) {
    releaseProviderRequestSlot()
  }
  await Promise.all(reads)
  expect(started).toEqual(['local', 'remote', 'typeahead'])
})
