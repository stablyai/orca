import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import type { SettingsSearchEntry } from '../search/settings-search'

export const getChatNamingSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  targetSectionId: 'chat-names',
  title: translate('settings.chat.names.title', 'Chat names'),
  description: translate(
    'settings.chat.names.description',
    'Choose a default title for new chats or customize title generation in Advanced.'
  ),
  keywords: searchKeywords([
    ['settings.chat.names.enable', 'Name chats automatically'],
    ['settings.chat.names.searchAgent', 'agent'],
    ['settings.chat.names.method', 'Default chat title'],
    ['settings.chat.names.firstMessage', 'Use first message'],
    ['settings.chat.names.generateWithAgent', 'Generate with the chat’s agent'],
    ['settings.chat.names.antigravity', 'Generate chat titles with Antigravity'],
    ['settings.chat.names.searchTemplate', 'command template']
  ])
}))

/** The chat-name recipe row inside the Advanced disclosure, where the naming agent is chosen. */
export const CHAT_NAME_AGENT_SECTION_ID = 'chat-names-agent'
