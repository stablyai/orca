import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { nativeChatShowsBotItemCards } from '#shared/native-chat/settings/native-chat-appearance-settings'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { matchesSettingsSearch } from '../search/settings-search'
import { getChatBotItemCardsEntry, getChatBotChatsTitle } from './chat-bot-chats-search'

export function ChatBotChatsSetting({
  settings,
  updateSettings,
  forceVisible = false
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  forceVisible?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const query = useAppStoreKey('settingsSearchQuery')
  const entry = getChatBotItemCardsEntry()
  if (!forceVisible && !matchesSettingsSearch(query, [entry])) {
    return null
  }
  const itemCards = nativeChatShowsBotItemCards(settings)
  return (
    <SettingsGroup id="chat-bot-chats" title={getChatBotChatsTitle(t)}>
      <SearchableSetting
        {...entry}
        id={entry.targetSectionId}
        forceVisible={forceVisible}
        className="max-w-none"
      >
        <SettingsSwitchRow
          label={entry.title}
          description={entry.description}
          checked={itemCards}
          ariaLabel={entry.title}
          onChange={() => updateSettings({ nativeChatBotItemCards: !itemCards })}
        />
      </SearchableSetting>
    </SettingsGroup>
  )
}
