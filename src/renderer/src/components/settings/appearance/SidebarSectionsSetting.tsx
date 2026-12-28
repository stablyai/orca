import { useTranslate } from '@/i18n/use-translate'
import { DebouncedSettingsTextInput } from '../form-controls/DebouncedSettingsTextInput'
import { Badge } from '@/components/ui/badge'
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
  const t = useTranslate()
  const labelTitle = t('settings.botSectionLabel', 'Bots section name')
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
        {Object.entries(controls).map(([id, { icon: Icon, label, badge, ...control }]) => (
          <SettingsSwitchRow
            key={id}
            {...control}
            label={
              <span className="flex min-w-0 items-center gap-2.5">
                <Icon className="size-4 shrink-0 text-muted-foreground" />
                <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="min-w-0 wrap-anywhere">{label}</span>
                  {badge ? <Badge variant="warning">{badge}</Badge> : null}
                </span>
              </span>
            }
          />
        ))}
        <SettingsRow
          label={labelTitle}
          control={
            <DebouncedSettingsTextInput
              aria-label={labelTitle}
              maxLength={1000}
              className="w-44"
              placeholder={t('bots.section.title', 'Bots')}
              value={settings.botSectionLabel ?? ''}
              commit={(value) => updateSettings({ botSectionLabel: value })}
            />
          }
        />
      </SettingsGroupNestedRows>
    </SearchableSetting>
  )
}
