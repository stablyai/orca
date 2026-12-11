import { describe, expect, it } from 'vitest'
import { resolveSettingsSectionGroup } from './settings-lazy-section-groups'

describe('resolveSettingsSectionGroup', () => {
  it('loads the Office pane in its own group, not the advanced one that never renders it', () => {
    expect(resolveSettingsSectionGroup('office')).toBe('office')
  })

  it('leaves the neighbouring sections in their groups', () => {
    expect(resolveSettingsSectionGroup('automations')).toBe('setup-workflow')
    expect(resolveSettingsSectionGroup('advanced')).toBe('advanced')
  })
})
