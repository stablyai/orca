import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  nativeChatMarksNewMessages,
  nativeChatPinsBotQuestions
} from '../../../../../shared/native-chat/settings/native-chat-appearance-settings'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getChatBehaviorEntriesByKey } from './chat-behavior-search'

/** What a chat shows you on your return: the new-messages marker and a bot's open questions. */
export function ChatArrivalSettings({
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
  const pinBotQuestions = nativeChatPinsBotQuestions(settings)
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
        {...entries.pinBotQuestions}
        id={entries.pinBotQuestions.targetSectionId}
        forceVisible={forceVisible}
        className="max-w-none"
      >
        <SettingsSwitchRow
          label={entries.pinBotQuestions.title}
          description={entries.pinBotQuestions.description}
          checked={pinBotQuestions}
          ariaLabel={entries.pinBotQuestions.title}
          onChange={() => updateSettings({ nativeChatPinBotQuestions: !pinBotQuestions })}
        />
      </SearchableSetting>
    </>
  )
}
