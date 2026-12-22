// The owner's sidebar pins on a bot's chats: kept by the chat's /clear root, so a cleared chat stays
// pinned. A pin keeps the chat listed without a tab and stops every automatic close.
import { isOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import type { Bot } from '../../shared/bot-types'
import type { BotChatsOrganizeResult } from '../../shared/rpc-contract/bots-chat-organization-params'
import type { BotChatBaseChat } from './bot-chat-tree-base'
import { readBotChatBase, type BotChatTreeHost } from './bot-chat-tree-host'

/** A pin the chat can't take; its message says why. */
export class BotChatPinRefused extends Error {}

/** Why the chat can't be pinned; null when it can. Unpinning is never refused. */
export function botChatPinRefusal(chat: BotChatBaseChat | undefined): string | null {
  if (!chat) {
    return 'Only a chat of this agent can be pinned.'
  }
  if (chat.home || chat.whoseHome) {
    return 'Home Chat is always listed and never closes on its own.'
  }
  if (chat.closed) {
    return 'A closed chat can’t be pinned. Open it first.'
  }
  if (chat.empty) {
    return 'An empty chat can’t be pinned. Send it something first.'
  }
  return null
}

export type BotChatPinHost = BotChatTreeHost & { now?: () => number }

/** Pins or unpins `chatId` (any session of its lineage); throws the refusal when it can't be pinned. */
export async function setBotChatPin(
  host: BotChatPinHost,
  bot: Bot,
  chatId: string,
  pinned: boolean
): Promise<BotChatsOrganizeResult> {
  if (!isOrcaSessionId(chatId)) {
    if (pinned) {
      throw new BotChatPinRefused('Only a chat of this agent can be pinned.')
    }
    return { chatId, pinned: false }
  }
  const { build } = await readBotChatBase(host, bot)
  const root = build.rootOf(chatId)
  const chat = build.chats.get(root)
  const refusal = pinned ? botChatPinRefusal(chat) : null
  if (refusal) {
    throw new BotChatPinRefused(refusal)
  }
  host.db().setBotChatPinned(bot.id, root, pinned, host.now?.() ?? Date.now())
  return { chatId: root, pinned }
}
