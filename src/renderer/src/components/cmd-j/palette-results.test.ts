import { describe, expect, it } from 'vitest'
import { buildSettingsNavigationMetadata } from '@/components/settings/navigation/useSettingsNavigationMetadata'
import { buildCmdJSettingsResults, rankCmdJMiddleResults } from './palette-results'

describe('Cmd+J settings results', () => {
  it('opens the single DeepSeek provider result for its balance row wording', () => {
    const sections = buildSettingsNavigationMetadata({
      isMac: true,
      isWindows: false,
      isWebClient: false,
      repos: []
    })
    const settingsResults = buildCmdJSettingsResults(sections)
    const deepSeekId = 'settings:accounts:accounts-deepseek'

    expect(settingsResults.filter((result) => result.id === deepSeekId)).toHaveLength(1)
    const [top] = rankCmdJMiddleResults({
      query: 'account balance',
      settingsResults,
      actionResults: []
    })
    expect(top).toMatchObject({ id: deepSeekId, qualityClass: 'exact-intent' })
  })
})
