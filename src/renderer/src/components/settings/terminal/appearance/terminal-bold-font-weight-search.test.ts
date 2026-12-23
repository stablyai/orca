import { describe, expect, it } from 'vitest'
import { buildSettingsNavigationMetadata } from '../../navigation/useSettingsNavigationMetadata'
import {
  buildSettingsSearchResults,
  rankSettingsSearchResults
} from '../../navigation/settings-search-results'
import { matchesSettingsSearch } from '../../search/settings-search'
import { getTerminalAdvancedTypographySearchEntries } from './terminal-typography-search'

describe('Terminal bold font weight search', () => {
  it('lists the row in Settings search results', () => {
    const sections = buildSettingsNavigationMetadata({
      isMac: true,
      isWindows: false,
      isWebClient: false,
      repos: []
    })
    const results = rankSettingsSearchResults(
      'bold font weight',
      buildSettingsSearchResults(sections, () => undefined)
    )

    expect(results[0]?.section.id).toBe('appearance')
    expect(results[0]?.entry.title).toBe('Bold font weight')
  })

  // The Advanced typography group renders during a search only when this catalog matches.
  it('keeps the Advanced typography group shown while searching for it', () => {
    expect(
      matchesSettingsSearch('bold font weight', getTerminalAdvancedTypographySearchEntries())
    ).toBe(true)
  })
})
