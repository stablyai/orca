import { describe, expect, it } from 'vitest'
import {
  SETTINGS_SUB_PAGES_HIDING_COMPACT_BACK,
  settingsSubPageKey,
  showsSettingsCompactBackRow
} from './settings-compact-back-row'

describe('compact back row opt-out (hideCompactBack)', () => {
  it('renders the back row on every current sub-page and never on a section page', () => {
    expect(SETTINGS_SUB_PAGES_HIDING_COMPACT_BACK.size).toBe(0)
    expect(showsSettingsCompactBackRow('general:editor')).toBe(true)
    expect(showsSettingsCompactBackRow('mcp:server-1')).toBe(true)
    expect(showsSettingsCompactBackRow(null)).toBe(false)
  })

  it('hides the row only for a sub-page that opts out', () => {
    const hiding = new Set(['general:open-in'])
    expect(showsSettingsCompactBackRow('general:open-in', hiding)).toBe(false)
    expect(showsSettingsCompactBackRow('general:editor', hiding)).toBe(true)
  })

  it('keys a sub-page by identity, not title', () => {
    expect(settingsSubPageKey('general', 'editor', null)).toBe('general:editor')
    expect(settingsSubPageKey('mcp-servers', null, 'srv')).toBe('mcp:srv')
    expect(settingsSubPageKey('general', null, 'srv')).toBeNull()
    expect(settingsSubPageKey('terminal', 'editor', 'srv')).toBeNull()
  })
})
