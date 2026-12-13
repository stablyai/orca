import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'

export function getAntigravityAutoCompactSearchEntry() {
  return {
    targetSectionId: 'chat-antigravity-auto-compact',
    title: translate(
      'components.settings.nativeChat.antigravityAutoCompactTitle',
      'Antigravity auto-compact threshold'
    ),
    description: translate(
      'components.settings.nativeChat.antigravityAutoCompactCopy',
      'Sets AGY_CLI_AUTO_COMPACT_OVERRIDE for new Antigravity chats (for example 500K, 500000, 0.5M, or 80%). Leave empty to use agy defaults or your shell environment.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'components.settings.nativeChat.antigravityAutoCompactSearchAntigravity',
        'antigravity'
      ),
      ...translateSearchKeyword(
        'components.settings.nativeChat.antigravityAutoCompactSearchAgy',
        'agy'
      ),
      ...translateSearchKeyword(
        'components.settings.nativeChat.antigravityAutoCompactSearchCompact',
        'auto-compact'
      ),
      ...translateSearchKeyword(
        'components.settings.nativeChat.antigravityAutoCompactSearchEnv',
        'AGY_CLI_AUTO_COMPACT_OVERRIDE'
      )
    ]
  }
}
