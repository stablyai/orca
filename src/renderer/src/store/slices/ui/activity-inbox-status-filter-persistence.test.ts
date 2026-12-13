import { afterEach, expect, it, vi } from 'vitest'
import { createUIStore, makePersistedUI } from './ui-slice-test-harness'

afterEach(() => {
  vi.unstubAllGlobals()
})

it('saves the Activity status filter and restores it on the next launch', () => {
  const set = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('window', { api: { ui: { set } } })

  const store = createUIStore()
  store.getState().setActivityInboxStatusFilter('failed')
  expect(set).toHaveBeenCalledWith({ activityInboxStatusFilter: 'failed' })

  const next = createUIStore()
  next.getState().hydratePersistedUI(makePersistedUI({ activityInboxStatusFilter: 'failed' }))
  expect(next.getState().activityInboxStatusFilter).toBe('failed')
})

it('falls back to All for a missing or unknown saved status filter', () => {
  vi.stubGlobal('window', { api: { ui: { set: vi.fn().mockResolvedValue(undefined) } } })

  const store = createUIStore()
  store.getState().hydratePersistedUI(
    makePersistedUI({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: simulates a value written by a newer build.
      activityInboxStatusFilter: 'stale' as never
    })
  )
  expect(store.getState().activityInboxStatusFilter).toBe('all')

  store.getState().hydratePersistedUI(makePersistedUI({ activityInboxStatusFilter: undefined }))
  expect(store.getState().activityInboxStatusFilter).toBe('all')
})
