import { afterAll, describe, expect, it } from 'vitest'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { matchesSettingsSearch } from '../search/settings-search'
import {
  getBrowserPaneCombinedSearchEntries,
  getBrowserPaneSettingKeywords,
  getCachedBrowserPaneSearchEntries
} from './browser-pane-search'
import { getBrowserUserAgentSearchEntry } from './browser-user-agent-search'

describe('Browser settings search gates and row keywords across locales', () => {
  afterAll(async () => {
    await setRendererUiLanguage('en')
  })

  it('matches German localized keywords on both pane gates and row helpers', async () => {
    await setRendererUiLanguage('de')
    const platform = { isMac: true }
    const entries = getCachedBrowserPaneSearchEntries(platform)

    expect(matchesSettingsSearch('Website', [entries[2]])).toBe(true)
    expect(matchesSettingsSearch('gehostet', [entries[8]])).toBe(true)
    expect(matchesSettingsSearch('Datenverkehr', [entries[9]])).toBe(true)
    expect(matchesSettingsSearch('Datenverkehr', getBrowserPaneCombinedSearchEntries())).toBe(true)
    expect(getBrowserPaneSettingKeywords('defaultZoom', platform)).toBe(entries[2].keywords)
    expect(getBrowserPaneSettingKeywords('clientHostedRemote', platform)).toBe(entries[8].keywords)
    expect(getBrowserPaneSettingKeywords('sshWorkspaceRouting', platform)).toBe(entries[9].keywords)
  })

  it('matches Japanese localized keywords and preserves protocol and platform aliases', async () => {
    await setRendererUiLanguage('ja')
    const macEntries = getCachedBrowserPaneSearchEntries({ isMac: true })
    const winEntries = getCachedBrowserPaneSearchEntries({ isMac: false })

    expect(matchesSettingsSearch('レンダリング', [macEntries[8]])).toBe(true)
    expect(matchesSettingsSearch('ストリーム', [macEntries[8]])).toBe(true)
    expect(matchesSettingsSearch('ストリーミング', [macEntries[8]])).toBe(true)
    expect(getBrowserPaneSettingKeywords('clientHostedRemote', { isMac: true })).toContain(
      'ストリーミング'
    )
    expect(getBrowserPaneSettingKeywords('clientHostedRemote', { isMac: true })).toContain(
      'ストリーム'
    )
    expect(matchesSettingsSearch('トラフィック', [macEntries[9]])).toBe(true)
    expect(matchesSettingsSearch('https', [macEntries[3]])).toBe(true)
    expect(matchesSettingsSearch('localhost', [macEntries[6]])).toBe(true)
    expect(matchesSettingsSearch('ssh', [macEntries[9]])).toBe(true)
    expect(matchesSettingsSearch('user-agent', [getBrowserUserAgentSearchEntry()])).toBe(true)
    expect(getBrowserPaneSettingKeywords('linkRouting', { isMac: true })).toContain('cmd')
    expect(getBrowserPaneSettingKeywords('linkRouting', { isMac: false })).toContain('ctrl')
    expect(winEntries[3].keywords).toContain('ctrl')
  })

  it('matches Korean stream and streaming keywords on the remote server gate and row helper', async () => {
    await setRendererUiLanguage('ko')
    const platform = { isMac: true }
    const entries = getCachedBrowserPaneSearchEntries(platform)
    const rowKeywords = getBrowserPaneSettingKeywords('clientHostedRemote', platform)

    expect(matchesSettingsSearch('스트림', [entries[8]])).toBe(true)
    expect(matchesSettingsSearch('스트리밍', [entries[8]])).toBe(true)
    expect(rowKeywords).toContain('스트림')
    expect(rowKeywords).toContain('스트리밍')
  })
})
