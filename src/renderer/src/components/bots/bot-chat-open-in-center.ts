// "Open in center pane" for a bot chat row: a closed chat's row opens Session History, so this is the
// way back to the conversation itself, as a tab with its full history.
import type { Bot } from '../../../../shared/bot-types'
import {
  botChatOffersOpenInCenter,
  type BotChatTreeChat
} from '../../../../shared/bots/bot-chat-tree'
import { openBotSession } from './bot-session-open'
import { resolveWorkspaceAction } from './workspace-agent-target'

/** Reopens the same chat as a tab in `workspaceId` (defaulting to the agent's Home). The shared open
 *  path focuses its tab when one is already open, and routes to the window that owns the bot. */
export function openBotChatInCenter(bot: Bot, chat: BotChatTreeChat, workspaceId?: string): void {
  if (!botChatOffersOpenInCenter(chat)) {
    return
  }
  const resolved = resolveWorkspaceAction(bot, workspaceId)
  openBotSession(resolved.agent, chat.chatId, resolved.workspaceId)
}
