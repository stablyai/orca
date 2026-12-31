import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import type { SettingsSearchEntry } from '../search/settings-search'

/** Whether subagent details open beside the conversation by default on wide panes. */
export function NativeChatSubagentBesideSetting({
  settings,
  updateSettings,
  entry,
  forceVisible
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  entry: SettingsSearchEntry & { targetSectionId: string; title: string; description: string }
  forceVisible: boolean
}): React.JSX.Element {
  const checked = settings.nativeChatSubagentBesideByDefault === true
  return (
    <SearchableSetting
      {...entry}
      id={entry.targetSectionId}
      forceVisible={forceVisible}
      className="max-w-none"
    >
      <SettingsSwitchRow
        label={entry.title}
        description={entry.description}
        checked={checked}
        ariaLabel={entry.title}
        onChange={() => updateSettings({ nativeChatSubagentBesideByDefault: !checked })}
      />
    </SearchableSetting>
  )
}
