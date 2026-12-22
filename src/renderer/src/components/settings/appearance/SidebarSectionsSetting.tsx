import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroupNestedRows } from '../section-layout/SettingsGroup'
import { SettingsRow, SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { getSidebarSectionsEntry } from './appearance-sidebar-search'
import { SIDEBAR_SECTIONS_ID } from '../../sidebar/sidebar-section-visibility'
import { useSidebarSectionControls } from '../../sidebar/sidebar-section-controls'

export function SidebarSectionsSetting({
  settings,
  updateSettings,
  forceVisible
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  forceVisible: boolean
}): React.JSX.Element {
  const sectionsEntry = getSidebarSectionsEntry()
  const controls = useSidebarSectionControls(settings, updateSettings)
  return (
    <SearchableSetting id={SIDEBAR_SECTIONS_ID} {...sectionsEntry} forceVisible={forceVisible}>
      <SettingsRow
        label={sectionsEntry.title}
        description={sectionsEntry.description}
        control={null}
      />
      <SettingsGroupNestedRows>
        {Object.entries(controls).map(([id, { icon: Icon, label, ...control }]) => (
          <SettingsSwitchRow
            key={id}
            {...control}
            label={
              <span className="inline-flex items-center gap-2.5">
                <Icon className="size-4 text-muted-foreground" />
                {label}
              </span>
            }
          />
        ))}
      </SettingsGroupNestedRows>
    </SearchableSetting>
  )
}
