import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export const getPinBotQuestionsEntry = () => ({
  targetSectionId: 'chat-pin-bot-questions',
  title: translate(
    'components.settings.nativeChat.pinBotQuestionsTitle',
    "Pin a bot's open questions"
  ),
  description: translate(
    'components.settings.nativeChat.pinBotQuestionsCopy',
    "In a bot's chat, a question waiting on you stays above the message box, with its replies, until it is answered."
  ),
  keywords: [
    ...translateSearchKeyword(
      'components.settings.nativeChat.pinBotQuestionsSearchNeedsYou',
      'needs you'
    ),
    ...translateSearchKeyword('components.settings.nativeChat.pinBotQuestionsSearchDock', 'dock')
  ]
})
