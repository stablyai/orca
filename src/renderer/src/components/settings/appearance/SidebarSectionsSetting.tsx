import { Badge } from '@/components/ui/badge'
import { useTranslate } from '@/i18n/use-translate'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroupNestedRows } from '../section-layout/SettingsGroup'
import {
  SettingsRow,
  SettingsSegmentedControl,
  SettingsSwitchRow
} from '../form-controls/SettingsFormControls'
import { getSidebarSectionsEntry } from './appearance-sidebar-search'
import { SIDEBAR_SECTIONS_ID } from '../../sidebar/sidebar-section-visibility'
import { useSidebarSectionControls } from '../../sidebar/sidebar-section-controls'

type SidebarLayout = NonNullable<GlobalSettings['sidebarSectionLayout']>

export function SidebarSectionsSetting({
  settings,
  updateSettings,
  forceVisible
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  forceVisible: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const layoutLabel = t('settings.sidebarLayout.label', 'Sidebar layout')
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
        <SettingsRow
          label={layoutLabel}
          control={
            <SettingsSegmentedControl<SidebarLayout>
              size="sm"
              ariaLabel={layoutLabel}
              value={settings.sidebarSectionLayout === 'tabs' ? 'tabs' : 'stacked'}
              onChange={(sidebarSectionLayout) => updateSettings({ sidebarSectionLayout })}
              options={[
                { value: 'stacked', label: t('settings.sidebarLayout.stacked', 'Stacked') },
                { value: 'tabs', label: t('settings.sidebarLayout.tabs', 'Tabs') }
              ]}
            />
          }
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
