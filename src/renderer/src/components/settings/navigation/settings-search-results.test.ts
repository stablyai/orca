import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { buildSettingsNavigationMetadata } from './useSettingsNavigationMetadata'
import {
  buildSettingsSearchResults,
  getSettingsSearchTitleMatchRanges,
  rankSettingsSearchResults
} from './settings-search-results'
import { matchesSettingsSearch, SETTINGS_SEARCH_QUERY_MAX_BYTES } from '../search/settings-search'
import { getAccountsDeepSeekBalanceRowSearchEntry } from '../accounts/accounts-deepseek-search'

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
    for (const query of ['DeepSeek balance', 'Account balance', 'prepaid', 'prepaid balance']) {
      expect(targetIds(query).filter((id) => id === 'accounts-deepseek')).toHaveLength(1)
    }
    const noisy = rankSettingsSearchResults('on us', results)
    expect(noisy.filter((result) => result.section.id === 'accounts')).toEqual([])
  })

  it('keeps the localized DeepSeek balance row visible for English balance queries', () => {
    const balanceRow = getAccountsDeepSeekBalanceRowSearchEntry()

    for (const query of [
      'prepaid',
      'prepaid balance',
      'account balance',
      'DeepSeek balance',
      '账户余额',
      '预付余额'
    ]) {
      expect(matchesSettingsSearch(query, balanceRow), query).toBe(true)
    }
    expect(matchesSettingsSearch('on us', balanceRow)).toBe(false)
  })
})

describe('getSettingsSearchTitleMatchRanges', () => {
  it('maps diacritic, NFD, Hangul, Kana, and surrogate-pair title ranges accurately', () => {
    const precomposed = 'Yapay zekâ kredileri'
    expect(getSettingsSearchTitleMatchRanges(precomposed, 'zeka')).toEqual([{ start: 6, end: 10 }])

    const decomposed = 'Yapay zeka\u0302 kredileri'
    const decomposedRanges = getSettingsSearchTitleMatchRanges(decomposed, 'zeka')
    expect(decomposedRanges).toEqual([{ start: 6, end: 11 }])
    expect(decomposed.slice(decomposedRanges[0].start, decomposedRanges[0].end)).toBe('zeka\u0302')

    expect(getSettingsSearchTitleMatchRanges('İmleç Opaklığı', 'imlec')).toEqual([
      { start: 0, end: 5 }
    ])

    const nfdHangul = '회의록'.normalize('NFD')
    const hangulRanges = getSettingsSearchTitleMatchRanges(nfdHangul, '회의')
    expect(hangulRanges).toEqual([{ start: 0, end: 4 }])
    expect(nfdHangul.slice(hangulRanges[0].start, hangulRanges[0].end)).toBe(
      '회의'.normalize('NFD')
    )

    const nfdKana = 'が'.normalize('NFD')
    expect(getSettingsSearchTitleMatchRanges(nfdKana, 'が')).toEqual([{ start: 0, end: 2 }])

    const emojiTitle = '🚀 Café'
    const emojiRanges = getSettingsSearchTitleMatchRanges(emojiTitle, 'cafe')
    expect(emojiRanges).toEqual([{ start: 3, end: 7 }])
    expect(emojiTitle.slice(emojiRanges[0].start, emojiRanges[0].end)).toBe('Café')

    expect(getSettingsSearchTitleMatchRanges('GitHub Copilot 用量', '用量')).toEqual([
      { start: 15, end: 17 }
    ])
    expect(getSettingsSearchTitleMatchRanges('アカウント残高', '残高')).toEqual([
      { start: 5, end: 7 }
    ])
    expect(getSettingsSearchTitleMatchRanges('계정 및 사용량', '사용량')).toEqual([
      { start: 5, end: 8 }
    ])
    expect(getSettingsSearchTitleMatchRanges('Показать ещё', 'еще')).toEqual([
      { start: 9, end: 12 }
    ])
    expect(getSettingsSearchTitleMatchRanges('Настройки прокси', 'настроики')).toEqual([
      { start: 0, end: 9 }
    ])

    expect(
      getSettingsSearchTitleMatchRanges('General', 'a'.repeat(SETTINGS_SEARCH_QUERY_MAX_BYTES + 1))
    ).toEqual([])

    expect(getSettingsSearchTitleMatchRanges('AI Provider Accounts', 'ai a')).toEqual([
      { start: 0, end: 2 },
      { start: 12, end: 13 }
    ])
    expect(getSettingsSearchTitleMatchRanges('AI Provider Accounts', 'ai accounts')).toEqual([
      { start: 0, end: 2 },
      { start: 12, end: 20 }
    ])
    expect(getSettingsSearchTitleMatchRanges('AI Provider Accounts', 'acounts')).toEqual([
      { start: 12, end: 20 }
    ])
  })
})

describe('Settings search ranking in English', () => {
  it('ranks AI Provider Accounts first for incremental, multi-word, and typo queries', () => {
    const sections = buildSettingsNavigationMetadata({
      isMac: true,
      isWindows: false,
      isWebClient: false,
      repos: []
    })
    const results = buildSettingsSearchResults(sections, () => undefined)
    for (const query of ['AI A', 'AI Ac', 'AI Accounts', 'accounts', 'ai acounts', 'aiprovider']) {
      const top = rankSettingsSearchResults(query, results)[0]
      expect(top?.section.id, query).toBe('accounts')
      expect(top?.isPane, query).toBe(true)
    }
  })
})
