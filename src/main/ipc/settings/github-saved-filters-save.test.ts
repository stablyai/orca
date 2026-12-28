import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { ProfileStateSqliteAuthority } from '../../persistence/profile-state/profile-state-sqlite-authority'
import { SettingsUpdate } from '../../../shared/rpc-contract/client-ui/client-settings-params'
import { saveGitHubSavedFilters } from './github-saved-filters-save'

const previous = [{ id: 'a', name: 'Open', query: 'is:open' }]
const written = [{ id: 'b', name: 'Closed', query: 'is:closed' }]
const later = [{ id: 'c', name: 'Later', query: 'is:pr' }]

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'saved-filters-'))
})
afterEach(async () => {
  vi.restoreAllMocks()
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

async function storeWithPrevious() {
  const store = createStore()
  await saveGitHubSavedFilters(store, previous, [])
  return store
}

function failWrites(count: number): void {
  const write = vi.spyOn(ProfileStateSqliteAuthority.prototype, 'writeSerializedDomains')
  for (let i = 0; i < count; i++) {
    write.mockImplementationOnce(() => {
      throw new Error('disk full')
    })
  }
}

it('restores the last durable list when overlapping saves both fail', async () => {
  const store = await storeWithPrevious()
  const published: unknown[] = []
  store.onSettingsChanged((updates) => published.push(updates.githubSavedFilters))
  failWrites(2)
  const results = await Promise.allSettled([
    saveGitHubSavedFilters(store, written, undefined),
    saveGitHubSavedFilters(store, later, undefined)
  ])
  expect(results.map(({ status }) => status)).toEqual(['rejected', 'rejected'])
  expect(store.getSettings().githubSavedFilters).toEqual(previous)
  // Other clients read the list again after each rollback.
  expect(published).toEqual([written, previous, later, previous])
})

it('refuses a save built on a list that failed to reach disk, and keeps saving', async () => {
  const store = await storeWithPrevious()
  failWrites(1)
  const failed = saveGitHubSavedFilters(store, written, previous)
  const stale = saveGitHubSavedFilters(store, [...written, ...later], written)
  await expect(failed).rejects.toThrow('disk full')
  await expect(stale).rejects.toThrow('github_saved_filters_changed')
  await saveGitHubSavedFilters(store, later, previous)
  await closeTestStores()
  expect(createStore().getSettings().githubSavedFilters).toEqual(later)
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
