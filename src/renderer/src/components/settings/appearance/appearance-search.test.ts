import { expect, it } from 'vitest'
import { matchesSettingsSearch } from '../search/settings-search'
import { getStatusBarEntries } from './appearance-search'
import { getStatusBarShowBothQuotasEntry } from './appearance-status-bar-show-both-quotas-search'

it('registers Show both quotas in the shared status bar search catalog (#72032)', () => {
  expect(getStatusBarEntries()).toContainEqual(getStatusBarShowBothQuotasEntry())
  expect(matchesSettingsSearch('Show both quotas', getStatusBarEntries())).toBe(true)
})
