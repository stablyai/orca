import { nativeChatMarksNewMessages } from '../../../../../shared/native-chat/settings/native-chat-appearance-settings'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getChatBehaviorEntriesByKey } from './chat-behavior-search'

/** How a reader meets the transcript: the new-messages mark and whether finished turns stay open. */
export function NativeChatReadingSwitches({
  settings,
  updateSettings,
  forceVisible
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  forceVisible: boolean
}): React.JSX.Element {
  const entries = getChatBehaviorEntriesByKey()
  const markNewMessages = nativeChatMarksNewMessages(settings)
  const expandFinishedTurns = settings.nativeChatExpandFinishedTurns === true
  return (
    <>
      <SearchableSetting
        {...entries.markNewMessages}
        id={entries.markNewMessages.targetSectionId}
        forceVisible={forceVisible}
        className="max-w-none"
      >
        <SettingsSwitchRow
          label={entries.markNewMessages.title}
          description={entries.markNewMessages.description}
          checked={markNewMessages}
          ariaLabel={entries.markNewMessages.title}
          onChange={() => updateSettings({ nativeChatMarkNewMessages: !markNewMessages })}
        />
      </SearchableSetting>
      <SearchableSetting
        {...entries.expandFinishedTurns}
        id={entries.expandFinishedTurns.targetSectionId}
        forceVisible={forceVisible}
        className="max-w-none"
      >
        <SettingsSwitchRow
          label={entries.expandFinishedTurns.title}
          description={entries.expandFinishedTurns.description}
          checked={expandFinishedTurns}
          ariaLabel={entries.expandFinishedTurns.title}
          onChange={() => updateSettings({ nativeChatExpandFinishedTurns: !expandFinishedTurns })}
        />
      </SearchableSetting>
    </>
  )
}
