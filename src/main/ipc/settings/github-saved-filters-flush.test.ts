import { expect, it, vi } from 'vitest'
import { SettingsUpdate } from '../../../shared/rpc-contract/client-ui/client-settings-params'
import { flushGitHubSavedFiltersOrRestore } from './github-saved-filters-flush'

const previous = [{ id: 'a', name: 'Open', query: 'is:open' }]
const written = [{ id: 'b', name: 'Closed', query: 'is:closed' }]

function storeWith(githubSavedFilters: unknown) {
  const store = {
    settings: { githubSavedFilters },
    flushPendingOrThrowAsync: () => Promise.reject(new Error('disk full')),
    getSettings: () => store.settings,
    updateSettings: vi.fn((updates: { githubSavedFilters?: unknown }) => {
      store.settings = { ...store.settings, ...updates }
    })
  }
  return store
}

it('puts back the previous list and tells listeners when the disk write fails', async () => {
  const store = storeWith(written)
  await expect(flushGitHubSavedFiltersOrRestore(store, previous)).rejects.toThrow('disk full')
  expect(store.getSettings().githubSavedFilters).toEqual(previous)
  expect(store.updateSettings).toHaveBeenCalledWith(
    { githubSavedFilters: previous },
    { notifyListeners: true }
  )
})

it('keeps a later write that replaced the failed list', async () => {
  const later = [{ id: 'c', name: 'Later', query: 'is:pr' }]
  const store = storeWith(written)
  store.flushPendingOrThrowAsync = () => {
    // Another client saves while this write is still on its way to disk.
    store.settings = { githubSavedFilters: later }
    return Promise.reject(new Error('disk full'))
  }
  await expect(flushGitHubSavedFiltersOrRestore(store, previous)).rejects.toThrow('disk full')
  expect(store.getSettings().githubSavedFilters).toEqual(later)
  expect(store.updateSettings).not.toHaveBeenCalled()
})

it('refuses a malformed list from a paired client instead of clearing the saved one', () => {
  expect(SettingsUpdate.safeParse({ githubSavedFilters: 'all' }).success).toBe(false)
  expect(
    SettingsUpdate.safeParse({ githubSavedFilters: [...written, { id: 'x', name: 'No query' }] })
      .success
  ).toBe(false)
  expect(SettingsUpdate.safeParse({ githubSavedFilters: [] }).data).toEqual({
    githubSavedFilters: []
  })
})
