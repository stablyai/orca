import { afterEach, expect, it, vi } from 'vitest'
import { createUIStore, makePersistedUI } from './ui-slice-test-harness'

afterEach(() => vi.unstubAllGlobals())

function stubUISet() {
  const set = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('window', { api: { ui: { set } } })
  return set
}

it('sends a picked usage order to be saved', () => {
  const set = stubUISet()
  const store = createUIStore()
  store.getState().setUsageOrder('most-left')
  expect(set).toHaveBeenCalledWith({ usageOrder: 'most-left' })
  expect(store.getState().usageOrder).toBe('most-left')
})

it('restores the saved usage order and reads an unknown one as Least left', () => {
  stubUISet()
  const store = createUIStore()
  expect(store.getState().usageOrder).toBe('least-left')
  store.getState().hydratePersistedUI(makePersistedUI({ usageOrder: 'soonest-reset' }), 'startup')
  expect(store.getState().usageOrder).toBe('soonest-reset')

  const unknown = makePersistedUI()
  Reflect.set(unknown, 'usageOrder', 'newest-first')
  store.getState().hydratePersistedUI(unknown, 'startup')
  expect(store.getState().usageOrder).toBe('least-left')
})

it('takes the usage order another window saved', () => {
  stubUISet()
  const store = createUIStore()
  store.getState().hydratePersistedUI(makePersistedUI({ usageOrder: 'most-left' }), 'startup')
  store.getState().hydratePersistedUI(makePersistedUI({ usageOrder: 'fixed' }), 'sync')
  expect(store.getState().usageOrder).toBe('fixed')
})
