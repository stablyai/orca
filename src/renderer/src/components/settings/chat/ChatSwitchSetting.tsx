import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import type { SettingsSearchEntry } from '../search/settings-search'

export function ChatSwitchSetting({
  entry,
  checked,
  onToggle,
  forceVisible
}: {
  entry: SettingsSearchEntry
  checked: boolean
  onToggle: () => void
  forceVisible: boolean
}): React.JSX.Element {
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
        onChange={onToggle}
      />
    </SearchableSetting>
  )
}
