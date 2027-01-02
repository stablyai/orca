import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getSystemTrayEntries } from '../appearance/appearance-system-presence-search'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { matchesSettingsSearch } from '../search/settings-search'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroup } from '../section-layout/SettingsGroup'

export function GeneralSystemTraySection({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const query = useAppStoreKey('settingsSearchQuery')
  const entries = getSystemTrayEntries()
  const [entry, taskbarEntry] = entries
  if (!entry || !matchesSettingsSearch(query, entries)) {
    return null
  }
  return (
    <SettingsGroup title={t('auto.components.settings.TerminalWindowSection.b96ba13ed1', 'Window')}>
      <SearchableSetting
        title={entry.title}
        description={entry.description}
        keywords={entry.keywords}
      >
        <SettingsSwitchRow
          label={t(
            'auto.components.settings.AppearancePane.95a5581f66',
            'Minimize to tray on close'
          )}
          description={t(
            'auto.components.settings.AppearancePane.b707773a0d',
            'Close the window to keep Orca running in the tray. On Linux without a detected tray, Orca minimizes.'
          )}
          checked={settings.minimizeToTrayOnClose === true}
          onChange={() =>
            updateSettings({
              minimizeToTrayOnClose: !settings.minimizeToTrayOnClose,
              minimizeToTaskbarOnClose: false
            })
          }
        />
      </SearchableSetting>
      {taskbarEntry ? (
        <SearchableSetting {...taskbarEntry} id="general-minimize-to-taskbar">
          <SettingsSwitchRow
            label={taskbarEntry.title}
            description={taskbarEntry.description}
            checked={settings.minimizeToTaskbarOnClose === true}
            onChange={() =>
              updateSettings({
                minimizeToTaskbarOnClose: !settings.minimizeToTaskbarOnClose,
                minimizeToTrayOnClose: false
              })
            }
          />
        </SearchableSetting>
      ) : null}
    </SettingsGroup>
  )
}
