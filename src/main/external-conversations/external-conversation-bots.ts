// A connector conversation in a bot's home: a native chat there, checked against the bot on every delivery.
import type { ConnectorWorkLink } from '../../shared/connector-work-link-contract'
import type {
  ConnectorAsker,
  ConnectorChoiceRef
} from '../../shared/connectors/connector-cloud-contract'
import type {
  ExternalConversationBot,
  ExternalConversationLink
} from '../../shared/connectors/external-conversation-link'
import { linkedChat, type LinkableChat } from './external-conversation-chat-delivery'
import { findLink, type ExternalConversationLinkStore } from './external-conversation-links'
import type { Bot } from '../../shared/bot-types'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { parseBotItemAskChoice } from '../bots/bot-item-question-origin-card'
import {
  refused,
  type ConnectorMessage,
  type ConversationKey,
  type ConversationOpener,
  type Delivery,
  type ReplyTarget
} from './external-conversation-types'

export type ConversationBots = {
  /** Why the bot takes no conversation now; null when it does. */
  refusal(botId: string): 'bot_not_found' | 'bot_paused' | null
  /** A new chat for a thread, made for whom the delivery that opens it is from; or the bot's
   *  current Chat. */
  open(target: ExternalConversationBot, opener: ConversationOpener): Promise<LinkableChat>
  /** The pull requests a bot conversation's work opened. */
  workLinks(link: ExternalConversationLink): Promise<ConnectorWorkLink[]>
  /** Records a choice press on an item's Needs-you Slack card; null when the press isn't one. */
  pressItemAsk?(input: {
    botId: string
    link: ExternalConversationLink
    deliveryId: string
    choice: ConnectorChoiceRef
    asker?: ConnectorAsker
  }): Promise<Delivery | null>
}

/**
 * The chat a bot conversation's delivery goes to, linked or not yet: a thread keeps the chat it started,
 * and a direct message goes to the bot's current Chat, which answers whoever wrote to it last.
 */
export async function botChatFor(
  store: ExternalConversationLinkStore,
  bots: ConversationBots | undefined,
  key: ConversationKey,
  bot: ExternalConversationBot,
  message: Pick<ConversationOpener, 'asker' | 'memorySource'>
): Promise<LinkableChat | Delivery> {
  if (!bots) {
    return refused('bot_not_found')
  }
  const refusal = bots.refusal(bot.botId)
  if (refusal) {
    return refused(refusal)
  }
  // A DM that ran in the bot's Chat, then given its own chat, opens one rather than keep the Chat.
  const linked = findLink(store, key)
  if (bot.kind === 'bot' && linked && linked.link.bot?.kind !== 'bot-chat') {
    return linkedChat(linked.workspace.worktreeId, linked.link)
  }
  return { ...(await bots.open(bot, { key, ...message })), bot }
}

/** Handles an item-ask choice press before chat delivery; null when the message is not one. */
export async function pressBotItemAsk(
  bots: ConversationBots | undefined,
  link: ExternalConversationLink,
  message: Pick<ConnectorMessage, 'asker' | 'choice'> & { deliveryId: string },
  signal: AbortSignal
): Promise<Delivery | null> {
  if (link.bot?.kind !== 'bot' || !parseBotItemAskChoice(message.choice) || !bots?.pressItemAsk) {
    return null
  }
  if (signal.aborted) {
    return refused('connectors_disabled')
  }
  const refusal = bots.refusal(link.bot.botId)
  if (refusal) {
    return refused(refusal)
  }
  return bots.pressItemAsk({
    botId: link.bot.botId,
    link,
    deliveryId: message.deliveryId,
    choice: message.choice!,
    ...(message.asker ? { asker: message.asker } : {})
  })
}

/**
 * Why a bot's chat may not post a reply into its conversation; null when it may, or when it is no
 * bot's. A bot's Chat answers whichever direct message wrote last, so it has no one conversation to
 * post into mid-turn.
 */
export function botReplyRefusal(
  { bot: speaksFor, worktreeId }: ReplyTarget,
  bots: readonly Pick<Bot, 'id' | 'folderWorkspaceId'>[]
): 'bot_chat_reply' | 'not_this_bots_conversation' | null {
  if (!speaksFor) {
    return null
  }
  if (speaksFor.kind === 'bot-chat') {
    return 'bot_chat_reply'
  }
  const bot = bots.find((entry) => entry.id === speaksFor.botId)
  return bot && folderWorkspaceKey(bot.folderWorkspaceId) === worktreeId
    ? null
    : 'not_this_bots_conversation'
}
