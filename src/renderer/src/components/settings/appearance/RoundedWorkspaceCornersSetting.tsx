import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { SettingsSearchEntry } from '../search/settings-search'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { useTranslate } from '@/i18n/use-translate'
import {
  getRoundedWorkspaceCornersEntries,
  ROUNDED_WORKSPACE_CORNERS_SETTING_ID
} from './appearance-rounded-workspace-corners-search'

export function RoundedWorkspaceCornersSetting({
  entry,
  enabled,
  updateSettings
}: {
  entry: SettingsSearchEntry | undefined
  enabled: boolean
  updateSettings: (updates: Partial<GlobalSettings>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const title = t('settings.appearance.roundedWorkspaceCorners.title', 'Rounded workspace corners')
  return (
    <SearchableSetting
      title={title}
      description={entry?.description}
      keywords={entry?.keywords ?? getRoundedWorkspaceCornersEntries()[0]?.keywords}
      id={ROUNDED_WORKSPACE_CORNERS_SETTING_ID}
    >
      <SettingsSwitchRow
        label={title}
        description={entry?.description}
        checked={enabled}
        onChange={() => updateSettings({ roundedWorkspaceCorners: !enabled })}
      />
    </SearchableSetting>
  )
}
