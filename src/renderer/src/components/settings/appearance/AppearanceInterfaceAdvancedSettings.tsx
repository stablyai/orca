import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { matchesSettingsSearch, normalizeSettingsSearchQuery } from '../search/settings-search'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroupDisclosure } from '../section-layout/SettingsGroupDisclosure'
import { ReduceVisualEffectsSetting } from './ReduceVisualEffectsSetting'
import { getReduceVisualEffectsEntries } from './appearance-reduce-visual-effects-search'
import { SmoothSpinnersSetting } from './SmoothSpinnersSetting'
import { getSmoothSpinnersEntries } from './appearance-smooth-spinners-search'
import { getTitlebarEntries } from './appearance-search'
import { getMenuBarIconEntries, getSystemTrayEntries } from './appearance-system-presence-search'

export function AppearanceInterfaceAdvancedSettings({
  settings,
  updateSettings,
  isDesktopMac,
  supportsSystemTray
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  isDesktopMac: boolean
  supportsSystemTray: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const searchQuery = useAppStoreKey('settingsSearchQuery')
  const titlebarEntry = getTitlebarEntries()[0]
  const reduceVisualEffectsEntry = getReduceVisualEffectsEntries()[0]
  const smoothSpinnersEntry = getSmoothSpinnersEntries()[0]
  const systemTrayEntry = getSystemTrayEntries({ showSystemTray: true })[0]
  const menuBarIconEntry = getMenuBarIconEntries({ showMenuBarIcon: true })[0]
  const advancedEntries = [
    ...getTitlebarEntries(),
    ...getReduceVisualEffectsEntries(),
    ...getSmoothSpinnersEntries(),
    ...getSystemTrayEntries({ showSystemTray: supportsSystemTray }),
    ...getMenuBarIconEntries({ showMenuBarIcon: isDesktopMac })
  ]
  const isSearching = normalizeSettingsSearchQuery(searchQuery).length > 0
  if (isSearching && !matchesSettingsSearch(searchQuery, advancedEntries)) {
    return null
  }

  return (
    <SettingsGroupDisclosure>
      <SearchableSetting
        title={t('auto.components.settings.AppearancePane.8063dd3b6b', 'App name in title bar')}
        description={titlebarEntry?.description}
        keywords={titlebarEntry?.keywords}
      >
        <SettingsSwitchRow
          label={t('auto.components.settings.AppearancePane.8063dd3b6b', 'App name in title bar')}
          checked={settings.showTitlebarAppName}
          onChange={() => updateSettings({ showTitlebarAppName: !settings.showTitlebarAppName })}
        />
      </SearchableSetting>

      <ReduceVisualEffectsSetting
        entry={reduceVisualEffectsEntry}
        enabled={settings.reduceVisualEffects === true}
        updateSettings={updateSettings}
      />

      <SmoothSpinnersSetting
        entry={smoothSpinnersEntry}
        enabled={settings.smoothSpinners === true}
        updateSettings={updateSettings}
      />

      {supportsSystemTray ? (
        <SearchableSetting
          title={t(
            'auto.components.settings.AppearancePane.95a5581f66',
            'Minimize to tray on close'
          )}
          description={systemTrayEntry?.description}
          keywords={systemTrayEntry?.keywords}
        >
          <SettingsSwitchRow
            label={t(
              'auto.components.settings.AppearancePane.95a5581f66',
              'Minimize to tray on close'
            )}
            // Explain the non-obvious platform restriction and keep-running consequence.
            description={t(
              'auto.components.settings.AppearancePane.b707773a0d',
              'Close the window to keep Orca running in the tray. On Linux without a detected tray, Orca minimizes.'
            )}
            checked={settings.minimizeToTrayOnClose === true}
            onChange={() =>
              updateSettings({ minimizeToTrayOnClose: !settings.minimizeToTrayOnClose })
            }
          />
        </SearchableSetting>
      ) : null}

      {isDesktopMac ? (
        <SearchableSetting
          title={t('settings.appearance.menuBarIcon.026624e2ec', 'Show menu bar icon')}
          description={menuBarIconEntry?.description}
          keywords={menuBarIconEntry?.keywords}
        >
          <SettingsSwitchRow
            label={t('settings.appearance.menuBarIcon.026624e2ec', 'Show menu bar icon')}
            // Hiding the status item preserves Dock activation and close-keeps-running behavior.
            description={t(
              'settings.appearance.menuBarIcon.description',
              'Access Orca and check activity from the macOS menu bar.'
            )}
            checked={settings.showMenuBarIcon !== false}
            onChange={() => updateSettings({ showMenuBarIcon: settings.showMenuBarIcon === false })}
          />
        </SearchableSetting>
      ) : null}
    </SettingsGroupDisclosure>
  )
}
