import type React from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { getShowOrchestrationButtonEntry } from './appearance-sidebar-search'

type ShowOrchestrationButtonSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

/** Toggle for showing the Orchestration navigation button in the rail or sidebar. */
export function ShowOrchestrationButtonSetting({
  settings,
  updateSettings
}: ShowOrchestrationButtonSettingProps): React.JSX.Element {
  const orchestrationButtonEntry = getShowOrchestrationButtonEntry()
  const appRailVisible = settings.experimentalAppRail === true
  const orchestrationButtonVisible = appRailVisible
    ? settings.showOrchestrationButton === true
    : settings.showOrchestrationSidebarButton !== false

  return (
    <SearchableSetting
      title={orchestrationButtonEntry.title}
      description={orchestrationButtonEntry.description}
      keywords={orchestrationButtonEntry.keywords}
    >
      <SettingsSwitchRow
        label={orchestrationButtonEntry.title}
        description={orchestrationButtonEntry.description}
        checked={orchestrationButtonVisible}
        onChange={() =>
          updateSettings(
            appRailVisible
              ? { showOrchestrationButton: !orchestrationButtonVisible }
              : { showOrchestrationSidebarButton: !orchestrationButtonVisible }
          )
        }
      />
    </SearchableSetting>
  )
}
