import { describe, expect, it } from 'vitest'
import { setRendererUiLanguage } from '@/i18n/i18n'
import type { UiLanguage } from '../../../../shared/i18n/ui-language'
import { buildSettingsNavigationMetadata } from '@/components/settings/navigation/useSettingsNavigationMetadata'
import { SETTINGS_PAGES } from '@/components/settings/navigation/settings-pages'
import {
  buildCmdJSettingsResults,
  rankCmdJMiddleResults,
  type CmdJRankedMiddleResult
} from './palette-results'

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

  it('finds each grouped Settings page by its sidebar title', () => {
    const sections = buildSettingsNavigationMetadata({
      isMac: true,
      isWindows: false,
      isWebClient: false,
      repos: []
    })
    const settingsResults = buildCmdJSettingsResults(sections)
    const sectionIds = new Set(sections.map((section) => section.id))
    for (const page of SETTINGS_PAGES.filter((p) => p.members.some((id) => sectionIds.has(id)))) {
      const results = rankCmdJMiddleResults({
        query: page.titleDefault,
        settingsResults,
        actionResults: []
      })
      const hit = results.find(
        (result) =>
          result.kind === 'settings' &&
          result.qualityClass === 'exact-intent' &&
          page.members.includes(result.sectionId)
      )
      expect(hit, page.titleDefault).toBeDefined()
    }
  })

  it('lists a single Han, Kana or Hangul character only where it starts a title', async () => {
    const rank = async (language: UiLanguage, query: string): Promise<CmdJRankedMiddleResult[]> => {
      await setRendererUiLanguage(language)
      const sections = buildSettingsNavigationMetadata({
        isMac: true,
        isWindows: false,
        isWebClient: false,
        repos: []
      })
      const settingsResults = buildCmdJSettingsResults(sections)
      return rankCmdJMiddleResults({ query, settingsResults, actionResults: [] })
    }
    const expectWeakTitleStartMatches = (results: CmdJRankedMiddleResult[], query: string) => {
      for (const result of results) {
        expect(result.title.startsWith(query), result.id).toBe(true)
        expect(result.qualityClass, result.id).toBe('partial-evidence')
      }
    }
    try {
      for (const [language, query] of [
        ['zh', '终'],
        ['ja', 'タ'],
        ['ko', '터']
      ] as const) {
        const results = await rank(language, query)
        expect(results.map((result) => result.id)).toContain('settings:terminal')
        expectWeakTitleStartMatches(results, query)
      }
      // 设/の sit inside every pane's keywords or titles; matching them there would list every row.
      for (const [language, query] of [
        ['zh', '设'],
        ['ja', 'の']
      ] as const) {
        expectWeakTitleStartMatches(await rank(language, query), query)
      }
      expect(await rank('en', 't')).toEqual([])
    } finally {
      await setRendererUiLanguage('en')
    }
  })
})
