import { afterAll, describe, expect, it } from 'vitest'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { matchesSettingsSearch } from '../search/settings-search'
import { getAccountsClaudeSearchEntries } from './accounts-claude-search'
import {
  getAccountsAntigravitySearchEntries,
  getAccountsGrokSearchEntries,
  getAccountsMiniMaxSearchEntries,
  getAccountsOpencodeSearchEntries,
  getAccountsPaneSearchEntries
} from './accounts-search'

describe('Accounts settings section search gates cover child localized keywords', () => {
  afterAll(async () => {
    await setRendererUiLanguage('en')
  })

  it('matches German child keywords on Claude, Antigravity, Grok, and MiniMax section gates', async () => {
    await setRendererUiLanguage('de')

    expect(matchesSettingsSearch('Zugangsdaten', getAccountsClaudeSearchEntries())).toBe(true)
    expect(matchesSettingsSearch('Neustart', getAccountsClaudeSearchEntries())).toBe(true)
    expect(matchesSettingsSearch('Neustart', getAccountsAntigravitySearchEntries())).toBe(true)
    expect(matchesSettingsSearch('Credits', getAccountsGrokSearchEntries())).toBe(true)
    expect(matchesSettingsSearch('Region', getAccountsMiniMaxSearchEntries())).toBe(true)
    expect(matchesSettingsSearch('Gruppe', getAccountsMiniMaxSearchEntries())).toBe(true)
    expect(matchesSettingsSearch('Zugangsdaten', getAccountsPaneSearchEntries())).toBe(true)
  })

  it('matches Japanese child keywords and preserved protocol aliases on OpenCode, MiniMax, and Grok', async () => {
    await setRendererUiLanguage('ja')

    expect(matchesSettingsSearch('APIキー', getAccountsOpencodeSearchEntries())).toBe(true)
    expect(matchesSettingsSearch('api key', getAccountsOpencodeSearchEntries())).toBe(true)
    expect(matchesSettingsSearch('リージョン', getAccountsMiniMaxSearchEntries())).toBe(true)
    expect(matchesSettingsSearch('グループ', getAccountsMiniMaxSearchEntries())).toBe(true)
    expect(matchesSettingsSearch('bearer', getAccountsMiniMaxSearchEntries())).toBe(true)
    expect(matchesSettingsSearch('general', getAccountsMiniMaxSearchEntries())).toBe(true)
    expect(matchesSettingsSearch('クレジット', getAccountsGrokSearchEntries())).toBe(true)
    expect(matchesSettingsSearch('APIキー', getAccountsPaneSearchEntries())).toBe(true)
  })
})
