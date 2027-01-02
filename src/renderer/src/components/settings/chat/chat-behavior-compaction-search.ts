import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../search/settings-search-keywords'

export function getChatBehaviorCompactionEntries() {
  return {
    idleCompaction: {
      targetSectionId: 'chat-idle-compaction',
      setting: 'nativeChatIdleCompaction' as const,
      title: translate(
        'components.settings.nativeChat.idleCompactionTitle',
        'Compact idle Claude chats'
      ),
      description: translate(
        'components.settings.nativeChat.idleCompactionCopy',
        "When a Claude chat over 200k tokens sits idle for most of an hour, compacts it before Claude's prompt cache expires, so your next message costs far less of your usage. Claude Code does the same in a terminal."
      ),
      keywords: searchKeywords([
        ['components.settings.nativeChat.idleCompactionSearchCompact', 'compact'],
        ['components.settings.nativeChat.idleCompactionSearchCache', 'cache'],
        ['components.settings.nativeChat.idleCompactionSearchUsage', 'usage']
      ])
    },
    backgroundCompaction: {
      targetSectionId: 'chat-background-compaction',
      setting: 'nativeChatBackgroundCompaction' as const,
      title: translate(
        'components.settings.nativeChat.backgroundCompactionTitle',
        'Background compaction'
      ),
      description: translate(
        'components.settings.nativeChat.backgroundCompactionCopy',
        'Prepare context summaries while the agent works in Codex, Claude, Pi, and OpenCode 2.3.1+. Precomputed summaries count toward usage even if the chat ends before compacting.'
      ),
      keywords: searchKeywords([
        ['components.settings.nativeChat.backgroundCompactionSearchCompact', 'compact'],
        ['components.settings.nativeChat.backgroundCompactionSearchBackground', 'background'],
        ['components.settings.nativeChat.backgroundCompactionSearchContext', 'context']
      ])
    }
  }
}
