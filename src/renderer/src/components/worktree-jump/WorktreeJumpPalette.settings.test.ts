import { afterEach, expect, it, vi } from 'vitest'
import { getPaletteEnterAction } from './selection/palette-enter-action'
import { createPaletteSettingsLoader } from './state/palette-settings-load'

afterEach(() => {
  vi.useRealTimers()
})

it('never activates the previous query, even if its selection could otherwise run immediately', () => {
  const search = {
    query: 'theme',
    deferredQuery: 'terminal',
    waitingForSettings: false,
    explicitSelection: false,
    droppedNavigation: false
  }
  expect(getPaletteEnterAction(search)).toBe('discard')
  expect(
    getPaletteEnterAction({ ...search, waitingForSettings: true, explicitSelection: true })
  ).toBe('discard')
})

it('only defers the implicit default while ranking, and abandons it after lost navigation', () => {
  const search = {
    query: 'terminal',
    deferredQuery: 'terminal',
    waitingForSettings: true,
    explicitSelection: false,
    droppedNavigation: false
  }
  expect(getPaletteEnterAction(search)).toBe('defer')
  expect(getPaletteEnterAction({ ...search, droppedNavigation: true })).toBe('discard')
  expect(getPaletteEnterAction({ ...search, explicitSelection: true })).toBe('activate')
})

it('renews the wait on the same suspended import across timeouts', async () => {
  vi.useFakeTimers()
  const pending = Promise.withResolvers<string>()
  const imports = [pending.promise, Promise.resolve('different import')]
  const waitForSettings = createPaletteSettingsLoader(() => imports.shift()!)
  for (let i = 0; i < 2; i++) {
    const expired = waitForSettings(new AbortController().signal)
    await vi.runOnlyPendingTimersAsync()
    expect(await expired).toEqual({ status: 'timed-out' })
  }
  const resumed = waitForSettings(new AbortController().signal)
  pending.resolve('metadata')
  expect(await resumed).toEqual({ status: 'loaded', module: 'metadata' })
})

it('detaches a closed opening while a later opening can recover from an import rejection', async () => {
  const pending = Promise.withResolvers<string>()
  const imports = [pending.promise, Promise.resolve('metadata')]
  const waitForSettings = createPaletteSettingsLoader(() => imports.shift()!)
  const first = new AbortController()
  const closed = waitForSettings(first.signal)
  first.abort()
  const next = waitForSettings(new AbortController().signal)
  pending.reject(new Error('unavailable'))
  expect(await closed).toBeNull()
  expect(await next).toEqual({ status: 'failed' })
  expect(await waitForSettings(new AbortController().signal)).toEqual({
    status: 'loaded',
    module: 'metadata'
  })
})
