import { describe, expect, it } from 'vitest'
import { buildSettingsNavigationMetadata } from '../../navigation/useSettingsNavigationMetadata'
import {
  buildSettingsSearchResults,
  rankSettingsSearchResults
} from '../../navigation/settings-search-results'

const ROWS = ['Offer to save passwords', 'Ask for Touch ID before filling'] as const

describe('Browser password preference search', () => {
  it.each(ROWS)('lists "%s" in Settings search results', (title) => {
    const sections = buildSettingsNavigationMetadata({
      isMac: true,
      isWindows: false,
      isWebClient: false,
      repos: []
    })
    const results = rankSettingsSearchResults(
      title,
      buildSettingsSearchResults(sections, () => undefined)
    )

    expect(results[0]?.section.id).toBe('browser')
    expect(results[0]?.entry.title).toBe(title)
  })
})
