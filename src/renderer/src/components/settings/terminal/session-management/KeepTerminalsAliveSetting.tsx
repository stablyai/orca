import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { getKeepTerminalsAliveSearchEntry } from './keep-terminals-alive-search'

export function KeepTerminalsAliveSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}): React.JSX.Element {
  const entry = getKeepTerminalsAliveSearchEntry(useTranslate())
  const keepAlive = settings.keepTerminalsAliveOnQuit !== false
  return (
    <SearchableSetting {...entry}>
      <SettingsSwitchRow
        label={entry.title}
        description={entry.description}
        checked={keepAlive}
        onChange={() => updateSettings({ keepTerminalsAliveOnQuit: !keepAlive })}
      />
    </SearchableSetting>
  )
}
