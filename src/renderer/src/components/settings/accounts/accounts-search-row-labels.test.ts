import { describe, expect, it } from 'vitest'
import { buildSettingsNavigationMetadata } from '../navigation/useSettingsNavigationMetadata'
import {
  buildSettingsSearchResults,
  rankSettingsSearchResults
} from '../navigation/settings-search-results'
import { matchesSettingsSearch } from '../search/settings-search'
import { getAccountsMiniMaxSearchEntries } from './accounts-minimax-search'
import { getAccountsZcodePlanSearchEntries } from './accounts-zcode-plan-search'

describe('Account Settings rows are reachable from Settings search by their visible labels', () => {
  it.each([
    ['MiniMax section', 'Group ID override'],
    ['MiniMax section', 'Usage model names'],
    ['ZCode section', 'Plan site']
  ])('%s gate matches the row label %s', (_section, query) => {
    const entries =
      query === 'Plan site'
        ? getAccountsZcodePlanSearchEntries({ includeCliSetup: true })
        : getAccountsMiniMaxSearchEntries()
    expect(matchesSettingsSearch(query, entries)).toBe(true)
  })

  it.each([
    ['Group ID override', 'accounts-minimax'],
    ['Usage model names', 'accounts-minimax'],
    ['Plan site', 'accounts-zcode']
  ])('lists %s in Settings search results', (query, targetSectionId) => {
    const sections = buildSettingsNavigationMetadata({
      isMac: true,
      isWindows: false,
      isWebClient: false,
      repos: []
    })
    const results = rankSettingsSearchResults(
      query,
      buildSettingsSearchResults(sections, () => undefined)
    )
    expect(
      results.some(
        (result) => result.entry.targetSectionId === targetSectionId && result.entry.title === query
      )
    ).toBe(true)
  })
})
