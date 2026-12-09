import { describe, expect, it } from 'vitest'
import { resolveSettingsSectionGroup } from './settings-lazy-section-groups'

describe('resolveSettingsSectionGroup', () => {
  it('loads Settings > API keys with the capability renderers, which hold its pane', () => {
    expect(resolveSettingsSectionGroup('api-keys')).toBe('capability')
  })
})
