import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '../../search/settings-search-keywords'

export function getCodexAppVisibilityTitle(t: Translate = translate): string {
  return t('settings.agents.codexAppVisibility.title', 'Hide Codex chats from the ChatGPT app')
}

export function getCodexAppVisibilityDescription(t: Translate = translate): string {
  return t(
    'settings.agents.codexAppVisibility.description',
    "Keep new Codex chats out of the Codex and ChatGPT apps' chat lists, as bot and worker chats already are. Needs Codex 0.169 or later."
  )
}

export function getCodexAppVisibilitySearchEntry() {
  return {
    title: getCodexAppVisibilityTitle(),
    description: getCodexAppVisibilityDescription(),
    keywords: searchKeywords([
      ['auto.components.settings.agents.search.5ded38b843', 'codex', { englishOnly: true }],
      ['auto.components.settings.terminal.search.3982d88725', 'history']
    ])
  }
}
