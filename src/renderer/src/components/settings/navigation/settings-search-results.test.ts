import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { buildSettingsNavigationMetadata } from './useSettingsNavigationMetadata'
import { buildSettingsSearchResults, rankSettingsSearchResults } from './settings-search-results'

// zh ships translated provider titles, so English queries only match through English keywords.
describe('Settings search with the shipped Chinese catalog', () => {
  beforeAll(async () => {
    await setRendererUiLanguage('zh')
  })

  afterAll(async () => {
    await setRendererUiLanguage('en')
  })

  it('finds provider settings by their English names without short-word noise', () => {
    const sections = buildSettingsNavigationMetadata({
      isMac: true,
      isWindows: false,
      isWebClient: false,
      repos: []
    })
    const results = buildSettingsSearchResults(sections, () => undefined)
    const targetIds = (query: string): string[] =>
      rankSettingsSearchResults(query, results).map((result) => result.targetId)

    expect(targetIds('GitHub Copilot usage')).toContain('accounts-copilot')
    for (const query of ['DeepSeek balance', 'Account balance']) {
      expect(targetIds(query).filter((id) => id === 'accounts-deepseek')).toHaveLength(1)
    }
    for (const query of ['OpenRouter balance', 'Credit balance']) {
      expect(targetIds(query).filter((id) => id === 'accounts-openrouter')).toHaveLength(1)
    }
    const noisy = rankSettingsSearchResults('on us', results)
    expect(noisy.filter((result) => result.section.id === 'accounts')).toEqual([])
  })
})
