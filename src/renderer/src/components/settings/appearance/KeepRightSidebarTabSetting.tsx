import type React from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { getKeepRightSidebarTabAcrossWorkspacesEntry } from './appearance-sidebar-search'

export function KeepRightSidebarTabSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}): React.JSX.Element {
  const entry = getKeepRightSidebarTabAcrossWorkspacesEntry()
  const keep = settings.keepRightSidebarTabAcrossWorkspaces === true
  return (
    <SearchableSetting {...entry}>
      <SettingsSwitchRow
        label={entry.title}
        description={entry.description}
        checked={keep}
        onChange={() => updateSettings({ keepRightSidebarTabAcrossWorkspaces: !keep })}
      />
    </SearchableSetting>
  )
}
