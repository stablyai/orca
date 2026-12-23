import type React from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { matchesSettingsSearch } from '../search/settings-search'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { getSystemTrayEntries } from './general-system-tray-search'

export function GeneralSystemTraySection({
  settings,
  updateSettings,
  supportsSystemTray = ['win32', 'linux'].includes(getRendererAppPlatform()) &&
    !isWebClientLocation()
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  supportsSystemTray?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const query = useAppStoreKey('settingsSearchQuery')
  const entries = getSystemTrayEntries({ showSystemTray: supportsSystemTray })
  const systemTrayEntry = entries[0]
  if (!systemTrayEntry || !matchesSettingsSearch(query, entries)) {
    return null
  }
  return (
    <SettingsGroup title={t('settings.general.window.title', 'Window')}>
      <SearchableSetting
        title={t('auto.components.settings.AppearancePane.95a5581f66', 'Minimize to tray on close')}
        description={systemTrayEntry.description}
        keywords={systemTrayEntry.keywords}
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
    </SettingsGroup>
  )
}
