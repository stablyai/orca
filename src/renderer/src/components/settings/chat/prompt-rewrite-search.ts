import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import type { Translate } from '@/i18n/use-translate'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export function promptRewriteDescription(t: Translate = translate): string {
  return t(
    'settings.chat.rewrite.description',
    'Only the selected text or draft goes to this computer’s chosen agent, even in remote chats. Keep {basePrompt} in the template.'
  )
}

export const getPromptRewriteEntry = createLocalizedCatalog(() => ({
  targetSectionId: 'prompt-rewrite',
  title: translate('keybindings.title.chatRewritePrompt', 'Enhance prompt'),
  description: promptRewriteDescription(),
  keywords: [
    ...translateSearchKeyword(
      'auto.components.settings.commit.message.ai.search.7e264b926b',
      'draft'
    ),
    ...translateSearchKeyword('settings.chat.rewrite.keyword', 'rewrite'),
    ...translateSearchKeyword('auto.components.settings.general.search.0efc9d96ad', 'prompt')
  ]
}))
