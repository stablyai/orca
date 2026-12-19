import { afterAll, describe, expect, it, vi } from 'vitest'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { isKimiApiVisible } from './accounts-kimi-api-search'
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

  it('keeps Kimi API search scoped to the local desktop across same-locale owner changes', () => {
    const local = { kind: 'local' } as const
    const remote = { kind: 'environment', environmentId: 'server' } as const
    const hasKimi = (target: typeof local | typeof remote, desktopHost = true) =>
      getAccountsPaneSearchEntries({ includeKimiApi: isKimiApiVisible(target, desktopHost) }).some(
        (entry) => entry.targetSectionId === 'accounts-kimi-api'
      )
    try {
      vi.stubGlobal('window', { api: { kimiApi: {} } })
      expect(hasKimi(local)).toBe(true)
      expect(hasKimi(remote)).toBe(false)
      expect(hasKimi(local, false)).toBe(false)
      expect(hasKimi(local)).toBe(true)
      vi.stubGlobal('window', { api: {} })
      expect(hasKimi(local)).toBe(false)
      vi.stubGlobal('window', { api: { kimiApi: {} }, __ORCA_WEB_CLIENT__: true })
      expect(hasKimi(local)).toBe(false)
    } finally {
      vi.unstubAllGlobals()
    }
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
