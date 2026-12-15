import { describe, expect, it } from 'vitest'
import { buildSettingsNavigationMetadata } from '../../navigation/useSettingsNavigationMetadata'
import {
  buildSettingsSearchResults,
  rankSettingsSearchResults
} from '../../navigation/settings-search-results'
import { matchesSettingsSearch } from '../../search/settings-search'
import { getTerminalRenderingSearchEntries } from './terminal-typography-search'

const QUERIES = [
  ['inline images', 'Inline images'],
  ['sixel', 'Inline images'],
  ['image previews', 'Pasted and dropped image previews']
] as const

describe('Terminal image settings search', () => {
  it.each(QUERIES)('lists %s in Settings search results', (query, title) => {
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

    expect(results[0]?.section.id).toBe('terminal')
    expect(results[0]?.entry.title).toBe(title)
  })

  // The Terminal pane renders its Rendering group during a search only when this catalog matches.
  it.each(QUERIES)('keeps the Rendering group shown while searching %s', (query) => {
    expect(matchesSettingsSearch(query, getTerminalRenderingSearchEntries())).toBe(true)
  })
})
