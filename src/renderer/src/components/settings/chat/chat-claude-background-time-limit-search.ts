import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import type { SettingsSearchEntry } from '../search/settings-search'

export const getChatClaudeBackgroundTimeLimitSearchEntry = createLocalizedCatalog(
  () =>
    ({
      targetSectionId: 'chat-claude-background-time-limit',
      title: translate(
        'components.settings.nativeChat.claudeBackgroundTimeLimitTitle',
        "Let Claude's background commands run past 30 minutes"
      ),
      description: translate(
        'components.settings.nativeChat.claudeBackgroundTimeLimitCopy',
        "Claude Code stops background commands in a chat, such as a watcher waiting on a long job, after 30 minutes because it treats Orca chats as unattended. Turn this on to let them run until they finish. Applies the next time a chat's agent starts."
      ),
      keywords: [
        ...translateSearchKeyword(
          'components.settings.nativeChat.claudeBackgroundTimeLimitSearchBackground',
          'background'
        ),
        ...translateSearchKeyword(
          'components.settings.nativeChat.claudeBackgroundTimeLimitSearchTimeout',
          'timeout'
        )
      ]
    }) satisfies SettingsSearchEntry
)
