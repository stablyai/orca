import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { getLeftSidebarAutoHideEntry } from './appearance-sidebar-search'

export function LeftSidebarAutoHideSetting({
  settings,
  updateSettings,
  forceVisible
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  forceVisible: boolean
}): React.JSX.Element {
  const entry = getLeftSidebarAutoHideEntry()
  const enabled = settings.leftSidebarAutoHide === true
  return (
    <SearchableSetting {...entry} forceVisible={forceVisible}>
      <SettingsSwitchRow
        label={entry.title}
        description={entry.description}
        checked={enabled}
        onChange={() => updateSettings({ leftSidebarAutoHide: !enabled })}
      />
    </SearchableSetting>
  )
}
