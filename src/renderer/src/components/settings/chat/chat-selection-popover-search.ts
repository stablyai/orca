import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export const CHAT_SELECTION_POPOVER_SETTING_SECTION_ID = 'chat-selection-popover'

export function getChatSelectionPopoverSearchEntry(): {
  targetSectionId: string
  title: string
  description: string
  keywords: string[]
} {
  return {
    targetSectionId: CHAT_SELECTION_POPOVER_SETTING_SECTION_ID,
    title: translate(
      'components.settings.nativeChat.selectionPopoverTitle',
      'Show Add to Chat button on text selection'
    ),
    description: translate(
      'components.settings.nativeChat.selectionPopoverCopy',
      'Selecting text in a chat shows a floating Add to Chat button. Turn off to hide it; copy on select and right-click Add to Chat still work.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'components.settings.nativeChat.selectionPopoverSearchSelection',
        'selection'
      ),
      ...translateSearchKeyword(
        'components.settings.nativeChat.selectionPopoverSearchPopover',
        'popover'
      ),
      ...translateSearchKeyword(
        'components.settings.nativeChat.selectionPopoverSearchQuote',
        'quote'
      )
    ]
  }
}
