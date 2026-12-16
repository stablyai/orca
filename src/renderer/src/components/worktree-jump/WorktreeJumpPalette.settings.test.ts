import { afterEach, expect, it, vi } from 'vitest'
import { getPaletteEnterAction } from './selection/palette-enter-action'
import { createPaletteSettingsLoader } from './state/palette-settings-load'

afterEach(() => {
  vi.useRealTimers()
})

it('buffers implicit Enter for the live query even when Settings is cached', () => {
  const search = {
    query: 'theme',
    deferredQuery: 'terminal',
    waitingForSettings: false,
    openInComposer: false,
    selectedItemId: 'new-terminal',
    explicitSelection: null,
    droppedNavigation: false
  }
  expect(getPaletteEnterAction(search)).toBe('defer')
  expect(getPaletteEnterAction({ ...search, query: 'terminal ' })).toBe('defer')
  expect(getPaletteEnterAction({ ...search, droppedNavigation: true })).toBe('discard')
  expect(getPaletteEnterAction({ ...search, openInComposer: true })).toBe('discard')
  const loading = { ...search, waitingForSettings: true }
  expect(getPaletteEnterAction(loading)).toBe('defer')
  expect(getPaletteEnterAction({ ...loading, droppedNavigation: true })).toBe('discard')
  expect(
    getPaletteEnterAction({
      ...loading,
      explicitSelection: { query: 'terminal', itemId: 'new-terminal' }
    })
  ).toBe('discard')
})

it('only defers the implicit default while ranking, and abandons it after lost navigation', () => {
  const search = {
    query: 'terminal',
    deferredQuery: 'terminal',
    waitingForSettings: true,
    openInComposer: false,
    selectedItemId: 'new-terminal',
    explicitSelection: null,
    droppedNavigation: false
  }
  expect(getPaletteEnterAction(search)).toBe('defer')
  const dropped = { ...search, droppedNavigation: true }
  expect(getPaletteEnterAction(dropped)).toBe('discard')
  expect(getPaletteEnterAction({ ...dropped, waitingForSettings: false })).toBe('discard')
  const explicitSelection = { query: 'terminal', itemId: 'new-terminal' }
  expect(getPaletteEnterAction({ ...dropped, explicitSelection })).toBe('activate')
  expect(
    getPaletteEnterAction({
      ...search,
      explicitSelection: { ...explicitSelection, query: 'browser' }
    })
  ).toBe('defer')
  expect(
    getPaletteEnterAction({ ...search, explicitSelection, selectedItemId: 'terminal-settings' })
  ).toBe('defer')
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
