import { Badge } from '@/components/ui/badge'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroupNestedRows } from '../section-layout/SettingsGroup'
import { SettingsRow, SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { getSidebarSectionsEntry } from './appearance-sidebar-search'
import { SIDEBAR_SECTIONS_ID } from '../../sidebar/sidebar-section-visibility'
import { useSidebarSectionControls } from '../../sidebar/sidebar-section-controls'
import { SidebarLayoutSetting } from './SidebarLayoutSetting'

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
        <SidebarLayoutSetting
          value={settings.sidebarSectionLayout}
          onChange={(sidebarSectionLayout) => updateSettings({ sidebarSectionLayout })}
        />
        {Object.entries(controls).map(([id, { icon: Icon, label, badge, ...control }]) => (
          <SettingsSwitchRow
            key={id}
            {...control}
            label={
              <span className="flex min-w-0 items-center gap-2.5">
                <Icon className="size-4 shrink-0 text-muted-foreground" />
                <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                  {label}
                  {badge ? <Badge variant="warning">{badge}</Badge> : null}
                </span>
              </span>
            }
          />
        ))}
      </SettingsGroupNestedRows>
    </SearchableSetting>
  )
}
