import { expect, it, vi } from 'vitest'
import { hourlyLookup } from './managed-runtime-latest-release'

it('lets a caller with a signal leave a stalled lookup another caller started without one', async () => {
  const answer = Promise.withResolvers<string>()
  const lookup = hourlyLookup(async (signal) => {
    const value = await answer.promise
    signal?.throwIfAborted()
    return value
  })
  const original = lookup.refresh()
  const controller = new AbortController()
  const joined = lookup.refresh(controller.signal)
  controller.abort(new Error('install cancelled'))
  await expect(joined).rejects.toThrow('install cancelled')
  answer.resolve('1.2.0')
  await original
  expect(lookup.latest()).toBe('1.2.0')
})

it('aborts a lookup when its only caller leaves and discards a late answer', async () => {
  const answer = Promise.withResolvers<string>()
  const firstSignal = Promise.withResolvers<AbortSignal | undefined>()
  let first = true
  const lookup = hourlyLookup((signal) => {
    if (!first) {
      return Promise.resolve('1.2.0')
    }
    first = false
    firstSignal.resolve(signal)
    return answer.promise
  })
  const controller = new AbortController()
  const abandoned = lookup.refresh(controller.signal)
  controller.abort(new Error('automatic updates disabled'))
  await expect(abandoned).rejects.toThrow('automatic updates disabled')
  expect((await firstSignal.promise)?.aborted).toBe(true)
  const current = lookup.refresh()
  await current
  answer.resolve('1.1.0')
  await Promise.resolve()
  await Promise.resolve()
  expect(lookup.latestWithFreshness()).toEqual({ value: '1.2.0', fresh: true })
})

it('forces the next refresh after invalidate while preserving the last value on failure', async () => {
  const fetchLatest = vi
    .fn<() => Promise<string>>()
    .mockResolvedValueOnce('2.1.275')
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce('2.1.280')
  const lookup = hourlyLookup(fetchLatest)
  await lookup.refresh()
  await lookup.refresh()
  expect(fetchLatest).toHaveBeenCalledTimes(1)

  expect(lookup.latestWithFreshness()).toEqual({ value: '2.1.275', fresh: true })
  lookup.invalidate()
  expect(lookup.latestWithFreshness().fresh).toBe(false)
  await expect(lookup.refresh()).rejects.toThrow('offline')
  expect(lookup.latestWithFreshness()).toEqual({ value: '2.1.275', fresh: false })
  await lookup.refresh()
  expect(lookup.latest()).toBe('2.1.280')
})

it('completes a post-invalidation refresh when invalidate runs mid-flight', async () => {
  let resolveFirst!: (v: string) => void
  const fetchLatest = vi
    .fn<() => Promise<string>>()
    .mockImplementationOnce(() => new Promise<string>((r) => (resolveFirst = r)))
    .mockResolvedValueOnce('2.1.280')
  const lookup = hourlyLookup(fetchLatest)
  const first = lookup.refresh()
  lookup.invalidate()
  const refreshed = lookup.refresh()
  resolveFirst('2.1.275')
  await Promise.all([first, refreshed])
  expect(lookup.latest()).toBe('2.1.280')
  expect(fetchLatest).toHaveBeenCalledTimes(2)
})
