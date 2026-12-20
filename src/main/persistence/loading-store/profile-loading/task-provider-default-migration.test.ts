import { describe, expect, it } from 'vitest'
import { migrateTaskProviderDefaults } from './task-provider-default-migration'

function loadVisibleProviders(defaultedForNotion: boolean): unknown {
  const settings = {
    visibleTaskProviders: ['github' as const],
    visibleTaskProvidersDefaultedForJira: true,
    visibleTaskProvidersDefaultedForNotion: defaultedForNotion
  }
  return migrateTaskProviderDefaults(settings, () => {}).visibleTaskProviders
}

describe('Notion task provider default migration', () => {
  it('shows Notion once to existing profiles and respects hiding it afterwards', () => {
    expect(loadVisibleProviders(false)).toEqual(['github', 'notion'])
    expect(loadVisibleProviders(true)).toEqual(['github'])
  })
})
