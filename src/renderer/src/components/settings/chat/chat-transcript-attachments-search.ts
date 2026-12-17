import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getChatTranscriptAttachmentsEntry = createLocalizedCatalog(() => ({
  targetSectionId: 'chat-transcript-attachments',
  title: translate(
    'components.settings.nativeChat.transcriptAttachmentsTitle',
    'Offer earlier chats in new chats'
  ),
  description: translate(
    'components.settings.nativeChat.transcriptAttachmentsCopy',
    "A new chat lists this workspace's earlier chats. Click one to attach its transcript to your first message, so the agent can pick up where it left off."
  ),
  keywords: [
    ...translateSearchKeyword(
      'components.settings.nativeChat.transcriptAttachmentsSearchTranscript',
      'transcript'
    ),
    ...translateSearchKeyword(
      'components.settings.nativeChat.transcriptAttachmentsSearchContext',
      'context'
    ),
    ...translateSearchKeyword(
      'components.settings.nativeChat.transcriptAttachmentsSearchHistory',
      'chat history'
    )
  ]
}))
