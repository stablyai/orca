// @vitest-environment happy-dom

import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { getAccountsCopilotSearchEntries } from '../accounts/accounts-copilot-search'
import {
  getAccountsDeepSeekBalanceRowSearchEntry,
  getAccountsDeepSeekSearchEntries
} from '../accounts/accounts-deepseek-search'
import { getAccountsPaneSearchEntries } from '../accounts/accounts-search'
import {
  getGeneralEditorSearchDescriptors,
  getGeneralEditorSearchEntries
} from '../editor/general-editor-search'
import { RichMarkdownSpellcheckSetting } from '../editor/RichMarkdownSpellcheckSetting'
import { getGeneralWorkspaceSearchDescriptors } from '../general/general-search'
import { GENERAL_SETTING_ANCHORS, GENERAL_SETTING_OWNERS } from '../general/general-setting-anchors'
import { resolveGeneralSubPage } from '../general/general-sub-pages'
import { getMobileSettingsPaneSearchEntries } from '../mobile/mobile-settings-search'
import {
  getSettingsSectionSearchEntries,
  type SettingsSearchEntry
} from '../search/settings-search'
import {
  getTerminalAppearanceSearchEntries,
  getTerminalPaneSearchEntries
} from '../terminal/terminal-search'
import { TerminalInteractionSection } from '../terminal/TerminalInteractionSection'
import { SearchableSetting } from './SearchableSetting'
import { SettingsSection } from './SettingsSection'
import { SettingsSearchScope } from './settings-section-search-context'

function visibleRowTitles(): string[] {
  return [...document.querySelectorAll('[data-settings-search-title]')].map(
    (row) => row.getAttribute('data-settings-search-title') ?? ''
  )
}

function renderInSection(
  query: string,
  sectionId: string,
  entries: readonly SettingsSearchEntry[],
  children: React.ReactNode
): string[] {
  useAppStore.setState({ settingsSearchQuery: query })
  const searchEntries = getSettingsSectionSearchEntries({
    title: sectionId,
    description: '',
    searchEntries: entries
  })
  render(
    <SettingsSection
      id={sectionId}
      title={sectionId}
      description=""
      searchEntries={searchEntries}
      isActive
    >
      {children}
    </SettingsSection>
  )
  return visibleRowTitles()
}

describe('SearchableSetting localized row filtering', () => {
  afterEach(async () => {
    cleanup()
    useAppStore.setState({ settingsSearchQuery: '' })
    await setRendererUiLanguage('en')
  })

  it('keeps rows visible for zh-Hant localized keywords and English aliases', async () => {
    await setRendererUiLanguage('zh-Hant')
    const terminalEntries = getTerminalPaneSearchEntries({ isMac: true, isWindows: false })

    const localizedTitles = renderInSection(
      '作用中',
      'terminal',
      terminalEntries,
      <TerminalInteractionSection
        settings={getDefaultSettings('/tmp')}
        updateSettings={() => {}}
        searchQuery="作用中"
      />
    )
    expect(localizedTitles).toContain('焦點跟隨滑鼠')

    cleanup()
    const englishAliasTitles = renderInSection(
      'active',
      'terminal',
      terminalEntries,
      <TerminalInteractionSection
        settings={getDefaultSettings('/tmp')}
        updateSettings={() => {}}
        searchQuery="active"
      />
    )
    expect(englishAliasTitles).toContain('焦點跟隨滑鼠')
  })

  it('matches General/Editor rows by targetSectionId even when translated titles diverge', async () => {
    await setRendererUiLanguage('zh-Hant')
    const editorEntries = getGeneralEditorSearchEntries()

    const titles = renderInSection(
      '紅色底線',
      'general',
      editorEntries,
      <RichMarkdownSpellcheckSetting
        settings={getDefaultSettings('/tmp')}
        updateSettings={() => {}}
      />
    )
    expect(titles).toContain('Markdown 拼字檢查（格式化文字）')
  })

  it('resolves cross-locale title-divergent rows without an id via section-scoped keywords', async () => {
    await setRendererUiLanguage('zh-Hant')
    const appearanceEntries = getTerminalAppearanceSearchEntries()
    // zh-Hant component title ("顏色覆寫設定") diverges from terminal-window-search ("顏色覆蓋").
    const colorOverridesTitle = '顏色覆寫設定'

    const titles = renderInSection(
      '配色',
      'appearance',
      appearanceEntries,
      <SearchableSetting
        title={colorOverridesTitle}
        description="unmatched description"
        keywords={['terminal', 'color', 'override', 'palette']}
      >
        <div>color-overrides-row</div>
      </SearchableSetting>
    )
    expect(titles).toContain(colorOverridesTitle)
  })

  it('isolates cross-section homonyms so Mobile pairing code does not match Editor code rows', async () => {
    await setRendererUiLanguage('zh-Hant')
    // Populate both catalogs so both "程式碼" (Editor) and "配對碼" (Mobile) exist for English "code".
    expect(getMobileSettingsPaneSearchEntries().length).toBeGreaterThan(0)
    const editorEntries = getGeneralEditorSearchEntries()

    const editorTitles = renderInSection(
      '配對碼',
      'general',
      editorEntries,
      <SearchableSetting
        title="Custom editor row"
        description="Custom editor row description"
        keywords={['code', 'editor']}
      >
        <div>editor-row</div>
      </SearchableSetting>
    )
    expect(editorTitles).toEqual([])
  })

  it('preserves localized keyword lookup across A -> B -> A language switches', async () => {
    await setRendererUiLanguage('zh-Hant')
    const initialEntries = getTerminalAppearanceSearchEntries()
    const colorOverridesTitle = '顏色覆寫設定'

    await setRendererUiLanguage('en')
    await setRendererUiLanguage('zh-Hant')

    // Even with entries cached prior to the A -> B -> A switch, lookup remains populated.
    const titles = renderInSection(
      '配色',
      'appearance',
      initialEntries,
      <SearchableSetting
        title={colorOverridesTitle}
        description="unmatched description"
        keywords={['terminal', 'color', 'override', 'palette']}
      >
        <div>color-overrides-row</div>
      </SearchableSetting>
    )
    expect(titles).toContain(colorOverridesTitle)
  })

  it('keeps single-entry provider rows visible while preserving child-row specificity for DeepSeek', async () => {
    await setRendererUiLanguage('zh-Hant')
    const accountsEntries = getAccountsPaneSearchEntries()
    const copilotEntries = getAccountsCopilotSearchEntries()
    const deepSeekEntries = getAccountsDeepSeekSearchEntries()
    const deepSeekBalanceEntry = getAccountsDeepSeekBalanceRowSearchEntry()

    // Single-entry provider card (Copilot): localized "狀態列" matches provider entry even though row lacks it.
    const copilotTitles = renderInSection(
      '狀態列',
      'accounts',
      accountsEntries,
      <SettingsSearchScope entries={copilotEntries}>
        <SearchableSetting
          title="AI credits"
          description="Copilot credits"
          keywords={['copilot', 'github', 'aic', 'ai credits', 'usage']}
        >
          <div>copilot-row</div>
        </SearchableSetting>
      </SettingsSearchScope>
    )
    expect(copilotTitles).toContain('AI credits')

    // Multi-row provider card (DeepSeek): narrow child-row query shows Balance row without leaking API key row.
    cleanup()
    const deepSeekNarrowTitles = renderInSection(
      '預付',
      'accounts',
      accountsEntries,
      <SettingsSearchScope entries={deepSeekEntries} childEntries={[deepSeekBalanceEntry]}>
        <SearchableSetting
          title="API key"
          description="DeepSeek key"
          keywords={['deepseek', 'dsh', 'api key', 'balance', 'credits', 'usage', 'status bar']}
        >
          <div>deepseek-key-row</div>
        </SearchableSetting>
        <SearchableSetting {...deepSeekBalanceEntry}>
          <div>deepseek-balance-row</div>
        </SearchableSetting>
      </SettingsSearchScope>
    )
    expect(deepSeekNarrowTitles).toEqual([deepSeekBalanceEntry.title])

    // Multi-row provider card (DeepSeek): provider-level localized keyword keeps both rows visible.
    cleanup()
    const deepSeekProviderTitles = renderInSection(
      '狀態列',
      'accounts',
      accountsEntries,
      <SettingsSearchScope entries={deepSeekEntries} childEntries={[deepSeekBalanceEntry]}>
        <SearchableSetting
          title="API key"
          description="DeepSeek key"
          keywords={['deepseek', 'dsh', 'api key', 'balance', 'credits', 'usage', 'status bar']}
        >
          <div>deepseek-key-row</div>
        </SearchableSetting>
        <SearchableSetting {...deepSeekBalanceEntry}>
          <div>deepseek-balance-row</div>
        </SearchableSetting>
      </SettingsSearchScope>
    )
    expect(deepSeekProviderTitles).toEqual(['API key', deepSeekBalanceEntry.title])

    // Negative query hides all rows.
    cleanup()
    const negativeTitles = renderInSection(
      'on us',
      'accounts',
      accountsEntries,
      <SettingsSearchScope entries={deepSeekEntries} childEntries={[deepSeekBalanceEntry]}>
        <SearchableSetting
          title="API key"
          description="DeepSeek key"
          keywords={['deepseek', 'dsh', 'api key', 'balance', 'credits', 'usage', 'status bar']}
        >
          <div>deepseek-key-row</div>
        </SearchableSetting>
        <SearchableSetting {...deepSeekBalanceEntry}>
          <div>deepseek-balance-row</div>
        </SearchableSetting>
      </SettingsSearchScope>
    )
    expect(negativeTitles).toEqual([])
  })

  it('maps every General setting anchor and targetSectionId to its owner sub-page', () => {
    const validOwners = new Set(['folder', 'worktrees', 'open-in', 'editor', null])

    for (const anchor of Object.values(GENERAL_SETTING_ANCHORS)) {
      expect(Object.hasOwn(GENERAL_SETTING_OWNERS, anchor)).toBe(true)
      expect(validOwners.has(GENERAL_SETTING_OWNERS[anchor])).toBe(true)
      if (anchor.startsWith('general-editor-')) {
        expect(resolveGeneralSubPage(anchor)).toBe('editor')
      }
    }

    expect(resolveGeneralSubPage(GENERAL_SETTING_ANCHORS.inlineBlame)).toBe('editor')

    for (const descriptor of [
      ...getGeneralWorkspaceSearchDescriptors(),
      ...getGeneralEditorSearchDescriptors()
    ]) {
      expect(descriptor.entry.targetSectionId).toBe(descriptor.sectionId)
      expect(resolveGeneralSubPage(descriptor.entry.targetSectionId)).toBe(descriptor.page)
      if (descriptor.sectionId !== GENERAL_SETTING_ANCHORS.autoSave) {
        expect(descriptor.page).not.toBeNull()
      }
    }
  })
})
