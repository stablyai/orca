import { expect, it } from 'vitest'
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
  answer.resolve('1.1.0')
  await current
  expect(lookup.latest()).toBe('1.2.0')
})
