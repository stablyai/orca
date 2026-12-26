import type React from 'react'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import type { getChatBehaviorEntriesByKey } from './chat-behavior-search'

type ChatBehaviorEntry = ReturnType<typeof getChatBehaviorEntriesByKey>[
  | 'bareGitHubReferences'
  | 'resumeOnRestart']

/** A searchable chat behavior switch labelled by its search entry. */
export function ChatBehaviorSwitchSetting({
  entry,
  forceVisible,
  checked,
  ariaLabel,
  onChange
}: {
  entry: ChatBehaviorEntry
  forceVisible: boolean
  checked: boolean
  ariaLabel?: string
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
        ariaLabel={ariaLabel ?? entry.title}
        onChange={onChange}
      />
    </SearchableSetting>
  )
}
