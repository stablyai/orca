import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'

// Own module keeps chat-behavior-search under max-lines.
export const getChatBehaviorPromptSuggestionsSearchEntry = () => ({
  targetSectionId: 'chat-prompt-suggestions',
  title: translate('components.settings.nativeChat.promptSuggestionsTitle', 'Suggested prompts'),
  description: translate(
    'components.settings.nativeChat.promptSuggestionsCopy',
    'Press Tab to accept. Each suggestion counts as an extra Claude or Codex request.'
  ),
  keywords: [
    ...translateSearchKeyword(
      'components.settings.nativeChat.promptSuggestionsSearchNext',
      'next prompt'
    ),
    ...translateSearchKeyword(
      'components.settings.nativeChat.promptSuggestionsSearchGhost',
      'ghost text'
    ),
    ...translateSearchKeyword(
      'components.settings.nativeChat.promptSuggestionsSearchAgents',
      'ACP Antigravity OpenCode Grok'
    ),
    // Russian wording for both the old «промпт» and the glossary «запрос» spellings; users search either.
    'Предлагаемые промпты',
    'следующий промпт',
    'следующий запрос'
  ]
})
