import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { matchesSettingsSearch, normalizeSettingsSearchQuery } from '../search/settings-search'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroupDisclosure } from '../section-layout/SettingsGroupDisclosure'
import { ReduceVisualEffectsSetting } from './ReduceVisualEffectsSetting'
import { getReduceVisualEffectsEntries } from './appearance-reduce-visual-effects-search'
import { getTitlebarEntries } from './appearance-search'
import { getMacInterfaceEntries } from './appearance-system-presence-search'

export function AppearanceInterfaceAdvancedSettings({
  settings,
  updateSettings,
  isDesktopMac
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  isDesktopMac: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const searchQuery = useAppStoreKey('settingsSearchQuery')
  const titlebarEntries = getTitlebarEntries(t)
  const reduceVisualEffectsEntries = getReduceVisualEffectsEntries(t)
  const [titlebarEntry] = titlebarEntries
  const [reduceVisualEffectsEntry] = reduceVisualEffectsEntries
  const macEntries = getMacInterfaceEntries({ showMacInterface: isDesktopMac }, t)
  const [menuBarIconEntry, tabContext] = macEntries
  const advancedEntries = [...titlebarEntries, ...reduceVisualEffectsEntries, ...macEntries]
  const isSearching = normalizeSettingsSearchQuery(searchQuery).length > 0
  if (isSearching && !matchesSettingsSearch(searchQuery, advancedEntries)) {
    return null
  }

  return (
    <SettingsGroupDisclosure
      forceOpen={isSearching && !!tabContext && matchesSettingsSearch(searchQuery, tabContext)}
    >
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
      {tabContext ? (
        <SearchableSetting {...tabContext} id={tabContext.settingsSearchTargetId}>
          <SettingsSwitchRow
            label={tabContext.title}
            description={tabContext.description}
            checked={settings.macTabAccessibilityContext === true}
            onChange={() =>
              updateSettings({ macTabAccessibilityContext: !settings.macTabAccessibilityContext })
            }
          />
        </SearchableSetting>
      ) : null}
    </SettingsGroupDisclosure>
  )
}
