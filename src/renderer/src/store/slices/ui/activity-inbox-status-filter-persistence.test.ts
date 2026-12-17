import { afterEach, expect, it, vi } from 'vitest'
import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'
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

it('saves the Activity source filter and restores it on the next launch', () => {
  const saved: Partial<PersistedUIState> = {}
  const set = vi.fn(async (patch: Partial<PersistedUIState>) => {
    Object.assign(saved, patch)
  })
  vi.stubGlobal('window', { api: { ui: { set } } })

  const store = createUIStore()
  store.getState().setActivityInboxSourceFilter('bots')

  const next = createUIStore()
  next.getState().hydratePersistedUI(makePersistedUI(saved))
  expect(next.getState().activityInboxSourceFilter).toBe('bots')
})

it('falls back to All for a missing or unknown saved source filter', () => {
  vi.stubGlobal('window', { api: { ui: { set: vi.fn().mockResolvedValue(undefined) } } })

  const store = createUIStore()
  store.getState().setActivityInboxSourceFilter('bots')
  expect(store.getState().activityInboxSourceFilter).toBe('bots')
  store.getState().hydratePersistedUI(
    makePersistedUI({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: simulates a value written by a newer build.
      activityInboxSourceFilter: 'stale' as never
    })
  )
  expect(store.getState().activityInboxSourceFilter).toBe('all')

  store.getState().setActivityInboxSourceFilter('agents')
  expect(store.getState().activityInboxSourceFilter).toBe('agents')
  store.getState().hydratePersistedUI(makePersistedUI({ activityInboxSourceFilter: undefined }))
  expect(store.getState().activityInboxSourceFilter).toBe('all')
})
