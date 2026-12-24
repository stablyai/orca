import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export const getChatBehaviorArrivalEntries = () => ({
  markNewMessages: {
    targetSectionId: 'chat-mark-new-messages',
    title: translate('components.settings.nativeChat.markNewMessagesTitle', 'Mark new messages'),
    description: translate(
      'components.settings.nativeChat.markNewMessagesCopy',
      'Mark where new messages start when you return. If you were at the latest message, scroll to the marker.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'components.settings.nativeChat.markNewMessagesSearchUnread',
        'unread'
      )
    ]
  },
  pinBotQuestions: {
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
  }
})
