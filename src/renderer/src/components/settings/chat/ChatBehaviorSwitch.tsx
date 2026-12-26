import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import type { SettingsSearchEntry } from '../search/settings-search'
import { SearchableSetting } from '../section-layout/SearchableSetting'

/** One searchable on/off row of the chat Behavior group. */
export function ChatBehaviorSwitch({
  entry,
  forceVisible,
  checked,
  onChange
}: {
  entry: SettingsSearchEntry
  forceVisible: boolean
  checked: boolean
  onChange: () => void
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
        onChange={onChange}
      />
    </SearchableSetting>
  )
}
