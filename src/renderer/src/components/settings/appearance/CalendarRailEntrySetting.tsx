import type React from 'react'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { getShowCalendarButtonEntry } from './appearance-sidebar-search'

export function CalendarRailEntrySetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const entry = getShowCalendarButtonEntry(t)
  return (
    <SearchableSetting
      title={entry.title}
      description={entry.description}
      keywords={entry.keywords}
    >
      <SettingsSwitchRow
        label={t('settings.appearance.showCalendarButton.label', 'Show Calendar & To-Do button')}
        description={t(
          'settings.appearance.showCalendarButton.description',
          'Show the Calendar & To-Do shortcut in the left navigation rail and enable local desktop reminders.'
        )}
        setting="showCalendarButton"
        checked={settings.showCalendarButton === true}
        onChange={() =>
          updateSettings({
            showCalendarButton: settings.showCalendarButton !== true
          })
        }
      />
    </SearchableSetting>
  )
}
