// The bot and the chat a tab shows, for what the tab says and offers about sharing it.
import { useBotForChatTab } from '@/lib/bots/workspaces/bot-workspace'
import type { Bot } from '#shared/bot-types'
import type { BotChatTreeChat } from '#shared/bots/chat-tree/bot-chat-tree'
import { normalizeExecutionHostId } from '#shared/execution-host/execution-host'
import { useBotChatOfSession } from './use-bot-chat-tree'

export type ChatTabOfSession = {
  workspaceId: string
  hostId: string | undefined
  sessionId: string
}

export function useBotChatOfTab({ workspaceId, hostId, sessionId }: ChatTabOfSession): {
  bot: Bot | null
  chat: BotChatTreeChat | null
} {
  const bot = useBotForChatTab(workspaceId, normalizeExecutionHostId(hostId) ?? undefined)
  return { bot, chat: useBotChatOfSession(bot, sessionId) }
}
