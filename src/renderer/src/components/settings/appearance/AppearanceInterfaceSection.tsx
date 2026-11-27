import type React from 'react'

import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { AppFontFamilyControl } from './fonts/AppFontFamilyControl'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { getThemeEntries, getTypographyEntries } from './appearance-search'
import { SHOW_UI_LANGUAGE_SETTING } from '@/i18n/supported-languages'
import { useTranslate } from '@/i18n/use-translate'
import { AppearanceThemeControl } from './themes/AppearanceThemeControl'
import { AppearanceInterfaceAdvancedSettings } from './AppearanceInterfaceAdvancedSettings'
import { AppearanceLanguageSetting } from './AppearanceLanguageSetting'
import { AppearanceThemeSlotSettings } from './AppearanceThemeSlotSettings'
import { AppearanceTimeFormatSetting } from './AppearanceTimeFormatSetting'
import { AppearanceZoomSetting } from './AppearanceZoomSetting'
import { PluginIconThemeSetting } from './PluginIconThemeSetting'

type AppearanceInterfaceSectionProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  applyTheme: (theme: 'system' | 'dark' | 'light') => void
  fontSuggestions: string[]
  isDesktopMac: boolean
  supportsSystemTray: boolean
  onRequestFontSuggestions?: () => void
  forceVisiblePrimary?: boolean
}

export function AppearanceInterfaceSection({
  settings,
  updateSettings,
  applyTheme,
  fontSuggestions,
  isDesktopMac,
  supportsSystemTray,
  onRequestFontSuggestions,
  forceVisiblePrimary = false
}: AppearanceInterfaceSectionProps): React.JSX.Element {
  const t = useTranslate()
  const themeEntry = getThemeEntries()[0]
  const themeLabel = t('auto.components.settings.AppearancePane.932ff1fbff', 'Theme')
  const typographyEntry = getTypographyEntries()[0]

  return (
    <>
      <SearchableSetting
        title={themeLabel}
        description={themeEntry?.description}
        keywords={themeEntry?.keywords}
        forceVisible={forceVisiblePrimary}
      >
        <SettingsRow
          label={themeLabel}
          control={
            <AppearanceThemeControl
              label={themeLabel}
              settings={settings}
              updateSettings={updateSettings}
              applyTheme={applyTheme}
            />
          }
        />
      </SearchableSetting>

      <AppearanceThemeSlotSettings
        settings={settings}
        updateSettings={updateSettings}
        forceVisible={forceVisiblePrimary}
      />

      <PluginIconThemeSetting
        pluginIconTheme={settings.pluginIconTheme}
        updateSettings={updateSettings}
        forceVisible={forceVisiblePrimary}
      />

      {SHOW_UI_LANGUAGE_SETTING ? (
        <AppearanceLanguageSetting
          uiLanguage={settings.uiLanguage}
          forceVisible={forceVisiblePrimary}
        />
      ) : null}

      <AppearanceTimeFormatSetting
        timeFormat={settings.timeFormat}
        forceVisible={forceVisiblePrimary}
        onChange={(timeFormat) => updateSettings({ timeFormat })}
      />

      <AppearanceZoomSetting forceVisible={forceVisiblePrimary} />

      <SearchableSetting
        title={t('auto.components.settings.AppearancePane.657a7230a2', 'Interface font')}
        description={typographyEntry?.description}
        keywords={typographyEntry?.keywords}
        forceVisible={forceVisiblePrimary}
      >
        <SettingsRow
          label={t('auto.components.settings.AppearancePane.657a7230a2', 'Interface font')}
          control={
            <AppFontFamilyControl
              value={settings.appFontFamily}
              suggestions={fontSuggestions}
              updateSettings={updateSettings}
              onRequestSuggestions={onRequestFontSuggestions}
            />
          }
        />
      </SearchableSetting>

      <AppearanceInterfaceAdvancedSettings
        settings={settings}
        updateSettings={updateSettings}
        isDesktopMac={isDesktopMac}
        supportsSystemTray={supportsSystemTray}
      />
    </>
  )
}
