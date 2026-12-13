import { expect, it, vi } from 'vitest'
import { hourlyLookup } from './managed-runtime-latest-release'

it('lets a caller with a signal leave a stalled lookup another caller started without one', async () => {
  const lookup = hourlyLookup(() => new Promise<string>(() => {}))
  void lookup.refresh()
  const controller = new AbortController()
  const joined = lookup.refresh(controller.signal)
  controller.abort(new Error('install cancelled'))
  await expect(joined).rejects.toThrow('install cancelled')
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
