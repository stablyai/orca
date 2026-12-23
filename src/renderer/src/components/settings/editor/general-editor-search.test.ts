import { afterAll, describe, expect, it } from 'vitest'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { GENERAL_SETTING_ANCHORS } from '../general/general-setting-anchors'
import { matchesSettingsSearch } from '../search/settings-search'
import { getAppearancePaneSearchEntries } from '../appearance/appearance-search'
import { buildSettingsNavigationMetadata } from '../navigation/useSettingsNavigationMetadata'
import {
  getPluginIconThemeSearchEntry,
  getThemeSlotSearchEntries
} from '../appearance/appearance-theme-slot-search'
import {
  getGeneralEditorSearchEntries,
  getGeneralEditorSettingKeywords
} from './general-editor-search'

describe('Editor and appearance search gates and row keywords across locales', () => {
  afterAll(async () => {
    await setRendererUiLanguage('en')
  })

  it('matches German localized keywords on editor and appearance gates and row helpers', async () => {
    await setRendererUiLanguage('de')

    expect(matchesSettingsSearch('Schriftfamilie', getGeneralEditorSearchEntries())).toBe(true)
    expect(matchesSettingsSearch('horizontales Scrollen', getGeneralEditorSearchEntries())).toBe(
      true
    )
    expect(matchesSettingsSearch('Rohtext', getGeneralEditorSearchEntries())).toBe(true)
    expect(getGeneralEditorSettingKeywords(GENERAL_SETTING_ANCHORS.fontFamily)).toContain(
      'Schriftfamilie'
    )
    expect(getGeneralEditorSettingKeywords(GENERAL_SETTING_ANCHORS.fontFamily)).toContain('cjk')
    expect(getGeneralEditorSettingKeywords(GENERAL_SETTING_ANCHORS.editorWrap)).toContain(
      'horizontales Scrollen'
    )
    expect(
      matchesSettingsSearch(
        'Symboldesign',
        getAppearancePaneSearchEntries({ showPluginIconTheme: true })
      )
    ).toBe(true)
    expect(matchesSettingsSearch('Symboldesign', getAppearancePaneSearchEntries())).toBe(false)
    expect(getAppearancePaneSearchEntries({ showPluginIconTheme: true })).toContain(
      getPluginIconThemeSearchEntry()
    )
    expect(getAppearancePaneSearchEntries()).not.toContain(getPluginIconThemeSearchEntry())
    expect(matchesSettingsSearch('Ordner', [getPluginIconThemeSearchEntry()])).toBe(true)
    expect(matchesSettingsSearch('folder', [getPluginIconThemeSearchEntry()])).toBe(true)
    expect(getPluginIconThemeSearchEntry().keywords).toContain('Symbol')
  })

  it('matches Japanese and Korean localized keywords and preserves technical aliases', async () => {
    await setRendererUiLanguage('ja')

    expect(matchesSettingsSearch('水平スクロール', getGeneralEditorSearchEntries())).toBe(true)
    expect(matchesSettingsSearch('フォントファミリー', getGeneralEditorSearchEntries())).toBe(true)
    expect(matchesSettingsSearch('プラグイン', getAppearancePaneSearchEntries())).toBe(true)
    expect(
      matchesSettingsSearch(
        'アイコンテーマ',
        getAppearancePaneSearchEntries({ showPluginIconTheme: true })
      )
    ).toBe(true)
    expect(matchesSettingsSearch('アイコンテーマ', getAppearancePaneSearchEntries())).toBe(false)
    expect(getThemeSlotSearchEntries().dark.keywords).toContain('プラグイン')
    expect(getGeneralEditorSettingKeywords(GENERAL_SETTING_ANCHORS.diffWhitespace)).toContain(
      'tabs'
    )

    await setRendererUiLanguage('ko')

    expect(matchesSettingsSearch('가로 스크롤', getGeneralEditorSearchEntries())).toBe(true)
    expect(matchesSettingsSearch('글꼴 패밀리', getGeneralEditorSearchEntries())).toBe(true)
    expect(
      matchesSettingsSearch(
        '아이콘 테마',
        getAppearancePaneSearchEntries({ showPluginIconTheme: true })
      )
    ).toBe(true)
    expect(matchesSettingsSearch('아이콘 테마', getAppearancePaneSearchEntries())).toBe(false)
    expect(matchesSettingsSearch('spellcheck', getGeneralEditorSearchEntries())).toBe(true)
  })

  it('indexes localized icon themes in navigation only when available', async () => {
    const getAppearanceEntries = (showPluginIconTheme: boolean) =>
      buildSettingsNavigationMetadata({
        isMac: true,
        isWindows: false,
        isWebClient: false,
        showPluginIconTheme,
        repos: []
      }).find((section) => section.id === 'appearance')?.searchEntries ?? []

    await setRendererUiLanguage('de')
    expect(matchesSettingsSearch('Symboldesign', getAppearanceEntries(true))).toBe(true)
    expect(matchesSettingsSearch('Symboldesign', getAppearanceEntries(false))).toBe(false)

    await setRendererUiLanguage('ja')
    expect(matchesSettingsSearch('アイコンテーマ', getAppearanceEntries(true))).toBe(true)
    expect(matchesSettingsSearch('アイコンテーマ', getAppearanceEntries(false))).toBe(false)
  })
})
