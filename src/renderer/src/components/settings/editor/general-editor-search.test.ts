import { afterAll, describe, expect, it } from 'vitest'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { GENERAL_SETTING_ANCHORS } from '../general/general-setting-anchors'
import { matchesSettingsSearch } from '../search/settings-search'
import { getAppearancePaneSearchEntries } from '../appearance/appearance-search'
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
    expect(matchesSettingsSearch('Symbol', getAppearancePaneSearchEntries())).toBe(true)
    expect(matchesSettingsSearch('Ordner', getAppearancePaneSearchEntries())).toBe(true)
    expect(getPluginIconThemeSearchEntry().keywords).toContain('Symbol')
  })

  it('matches Japanese and Korean localized keywords and preserves technical aliases', async () => {
    await setRendererUiLanguage('ja')

    expect(matchesSettingsSearch('水平スクロール', getGeneralEditorSearchEntries())).toBe(true)
    expect(matchesSettingsSearch('フォントファミリー', getGeneralEditorSearchEntries())).toBe(true)
    expect(matchesSettingsSearch('プラグイン', getAppearancePaneSearchEntries())).toBe(true)
    expect(matchesSettingsSearch('アイコン', getAppearancePaneSearchEntries())).toBe(true)
    expect(getThemeSlotSearchEntries().dark.keywords).toContain('プラグイン')
    expect(getGeneralEditorSettingKeywords(GENERAL_SETTING_ANCHORS.diffWhitespace)).toContain(
      'tabs'
    )

    await setRendererUiLanguage('ko')

    expect(matchesSettingsSearch('가로 스크롤', getGeneralEditorSearchEntries())).toBe(true)
    expect(matchesSettingsSearch('글꼴 패밀리', getGeneralEditorSearchEntries())).toBe(true)
    expect(matchesSettingsSearch('아이콘', getAppearancePaneSearchEntries())).toBe(true)
    expect(matchesSettingsSearch('spellcheck', getGeneralEditorSearchEntries())).toBe(true)
  })
})
