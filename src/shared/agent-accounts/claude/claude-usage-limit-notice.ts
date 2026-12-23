/** Used % at which the selected Claude account warns, once per window, before chats stop on it. */
export const CLAUDE_USAGE_LIMIT_NOTICE_PERCENT = { session: 90, weekly: 97 } as const

export type ClaudeUsageLimitNoticeSettings = {
  /** Absent means on. Also off while desktop notifications are off. */
  claudeUsageLimitNotice?: boolean
}
