import { expect, it, vi } from 'vitest'
import {
  capturePersistedUIWriteBaseline,
  diffPersistedUIWriteFields,
  persistedUIWriteFieldsToWireUpdate
} from './persisted-ui-write-baseline'
import { createUIStore, makePersistedUI } from './ui-slice-test-harness'

it('retains the most recent usage placement across stale sync and an in-flight write', () => {
  vi.stubGlobal('window', { api: { ui: { set: vi.fn().mockResolvedValue(undefined) } } })
  try {
    const store = createUIStore()
    const before = makePersistedUI({ statusBarMenuOnlyUsage: [] })
    store.getState().hydratePersistedUI(before, 'startup')

    store.getState().setStatusBarUsageDisplay('cursor', 'menu-only')
    store.getState().hydratePersistedUI(before, 'sync')
    expect(store.getState().statusBarMenuOnlyUsage).toEqual(['cursor'])

    const { persistedUIWriteBaseline, persistedUIWriteBaselineGeneration } = store.getState()
    if (!persistedUIWriteBaseline) {
      throw new Error('Expected to start with a hydrated UI baseline')
    }
    const flushed = diffPersistedUIWriteFields(
      capturePersistedUIWriteBaseline(store.getState()),
      persistedUIWriteBaseline
    )
    expect(persistedUIWriteFieldsToWireUpdate(flushed)).toEqual({
      statusBarMenuOnlyUsage: ['cursor']
    })

    const fields = ['statusBarMenuOnlyUsage'] as const
    store.getState().notePersistedUIWriteStarted(fields)
    store.getState().setStatusBarUsageDisplay('cursor', 'bar-and-menu')
    store
      .getState()
      .hydratePersistedUI(makePersistedUI({ statusBarMenuOnlyUsage: ['cursor'] }), 'sync')
    expect(store.getState().statusBarMenuOnlyUsage).toEqual([])

    store.getState().notePersistedUIWriteSettled(fields, flushed, {
      sentAtGeneration: persistedUIWriteBaselineGeneration
    })
    expect(store.getState().persistedUIWriteInFlightCounts).toEqual({})
    expect(store.getState().statusBarMenuOnlyUsage).toEqual([])
  } finally {
    vi.unstubAllGlobals()
  }
})
