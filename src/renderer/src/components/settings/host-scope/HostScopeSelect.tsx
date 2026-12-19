import { useTranslate } from '@/i18n/use-translate'
import {
  SettingsSearchableSelect,
  type SettingsSearchableSelectOption
} from '../form-controls/SettingsSearchableSelect'

/** The compact "Search hosts…" dropdown Settings, Fleet and the status bar popovers pick a host with. */
export function HostScopeSelect({
  value,
  options,
  onValueChange
}: {
  value: string
  options: SettingsSearchableSelectOption[]
  onValueChange: (value: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('auto.components.settings.SettingsHostScopePicker.label', 'Host')
  return (
    <div className="flex min-w-0 items-center text-settings-detail">
      <span className="sr-only">{label}</span>
      <SettingsSearchableSelect
        compact
        ariaLabel={label}
        value={value}
        groups={[{ key: 'settings-hosts', options }]}
        searchPlaceholder={t(
          'auto.components.settings.SettingsSearchableSelect.searchHosts',
          'Search hosts…'
        )}
        onValueChange={onValueChange}
      />
    </div>
  )
}
