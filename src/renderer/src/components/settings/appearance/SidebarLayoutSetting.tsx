import { useTranslate } from '@/i18n/use-translate'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { SettingsRow, SettingsSegmentedControl } from '../form-controls/SettingsFormControls'

type SidebarLayout = NonNullable<GlobalSettings['sidebarSectionLayout']>

export function SidebarLayoutSetting({
  value,
  onChange
}: {
  value: SidebarLayout | undefined
  onChange: (layout: SidebarLayout) => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('settings.sidebarLayout.label', 'Sidebar layout')
  return (
    <SettingsRow
      label={label}
      control={
        <SettingsSegmentedControl<SidebarLayout>
          size="sm"
          ariaLabel={label}
          value={value === 'tabs' ? 'tabs' : 'stacked'}
          onChange={onChange}
          options={[
            { value: 'stacked', label: t('settings.sidebarLayout.stacked', 'Stacked') },
            { value: 'tabs', label: t('settings.sidebarLayout.tabs', 'Tabs') }
          ]}
        />
      }
    />
  )
}
