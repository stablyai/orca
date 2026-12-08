import { afterEach, expect, it, vi } from 'vitest'
import { enqueueLocalImageLoad } from './local-image-load-queue'

afterEach(() => {
  vi.useRealTimers()
})

const never = (): boolean => false

it('frees the slot of a read that throws before returning a promise', async () => {
  const failures = Array.from({ length: 6 }, () =>
    enqueueLocalImageLoad<string>(() => {
      throw new Error('boom')
    }, never)
  )
  await expect(Promise.allSettled(failures)).resolves.toEqual(
    Array.from({ length: 6 }, () => expect.objectContaining({ status: 'rejected' }))
  )

  await expect(enqueueLocalImageLoad(() => Promise.resolve('ok'), never)).resolves.toBe('ok')
})

it('stops waiting on reads that never settle so later reads still run', async () => {
  vi.useFakeTimers()
  for (let index = 0; index < 6; index += 1) {
    void enqueueLocalImageLoad(() => new Promise<string>(() => {}), never)
  }
  const run = vi.fn(() => Promise.resolve('ok'))
  const queued = enqueueLocalImageLoad(run, never)
  expect(run).not.toHaveBeenCalled()

  await vi.advanceTimersByTimeAsync(30_000)

  expect(run).toHaveBeenCalledTimes(1)
  await expect(queued).resolves.toBe('ok')
})
