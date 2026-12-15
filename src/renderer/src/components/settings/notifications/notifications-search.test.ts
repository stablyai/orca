import { describe, expect, it } from 'vitest'
import { buildSettingsNavigationMetadata } from '../navigation/useSettingsNavigationMetadata'
import {
  buildSettingsSearchResults,
  rankSettingsSearchResults
} from '../navigation/settings-search-results'

describe('Notifications settings search', () => {
  it('finds the hidden workspaces toggle', () => {
    const sections = buildSettingsNavigationMetadata({
      isMac: true,
      isWindows: false,
      isWebClient: false,
      repos: []
    })
    const results = buildSettingsSearchResults(sections, () => undefined)
    const top = rankSettingsSearchResults('notify hidden workspaces', results)[0]

    expect(top?.section.id).toBe('notifications')
    expect(top?.entry.title).toBe('Notify about hidden workspaces')
  })
})
