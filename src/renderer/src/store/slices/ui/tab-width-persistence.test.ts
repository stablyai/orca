import { beforeEach, expect, it, vi } from 'vitest'
import type * as TabWidthPersistence from './tab-width-persistence'

const setWithAck = vi.fn()

async function loadPersistence(): Promise<typeof TabWidthPersistence> {
  vi.resetModules()
  vi.stubGlobal('window', { api: { ui: { setWithAck } } })
  return import('./tab-width-persistence')
}

beforeEach(() => {
  setWithAck.mockReset()
})

it('keeps a rejected patch pending and resends it with the next edit', async () => {
  const { persistTabWidthChange, pendingTabWidthChanges } = await loadPersistence()
  let rejectFirst!: (reason?: unknown) => void
  setWithAck.mockReturnValueOnce(
    new Promise<void>((_, reject) => {
      rejectFirst = reject
    })
  )
  persistTabWidthChange('a', 400)
  rejectFirst(new Error('offline'))
  await Promise.resolve()
  await Promise.resolve()
  expect(pendingTabWidthChanges()).toEqual({ a: 400 })

  let resolveSecond!: () => void
  setWithAck.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      resolveSecond = resolve
    })
  )
  persistTabWidthChange('b', null)
  expect(setWithAck).toHaveBeenLastCalledWith({ tabWidthsById: { a: 400, b: null } })
  resolveSecond()
  await Promise.resolve()
  await Promise.resolve()
  expect(pendingTabWidthChanges()).toEqual({})
})

it('keeps a newer edit pending when an older send for the same tab settles and preserves recency order', async () => {
  const { persistTabWidthChange, pendingTabWidthChanges } = await loadPersistence()
  let resolveFirst!: () => void
  setWithAck.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      resolveFirst = resolve
    })
  )
  setWithAck.mockReturnValue(new Promise<void>(() => {}))
  persistTabWidthChange('a', 300)
  persistTabWidthChange('b', 360)
  persistTabWidthChange('a', 500)
  expect(Object.keys(pendingTabWidthChanges())).toEqual(['b', 'a'])
  resolveFirst()
  await Promise.resolve()
  await Promise.resolve()
  expect(Object.entries(pendingTabWidthChanges())).toEqual([
    ['b', 360],
    ['a', 500]
  ])
})
