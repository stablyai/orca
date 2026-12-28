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
import { isNativeChatAgent } from '../../shared/agent-launch/permissions/agent-chat-permission-support'
import type { StructuredAgentSessionTargetSelection } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { linkedChat, type LinkableChat } from './external-conversation-chat-delivery'
import type { ConversationChatHost } from './external-conversation-chat'
import { findLink, type ExternalConversationLinkStore } from './external-conversation-links'
import { writeLinkFact } from './external-conversation-link-writes'
import type { Bot } from '../../shared/bot-types'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { isBotItemAskChoicePostId } from '../bots/items/bot-item-question-origin-card'
import {
  refused,
  type ConnectorMessage,
  type ConversationKey,
  type ConversationOpener,
  type Delivery,
  type ReplyTarget
} from './external-conversation-types'

export type ClosedTabReopenHandle = {
  /** Republishes the owner's closed tab (`activate: false`) after confirmed accepted delivery; never throws. */
  reopen: () => Promise<void>
  /** Releases listeners if the delivery did not finish accepted. */
  dispose: () => void
}

export type ConversationBots = {
  /** Why the bot takes no conversation now; null when it does. */
  refusal(botId: string): 'bot_not_found' | 'bot_paused' | null
  /** A new chat for a thread, made for whom the delivery that opens it is from; or the bot's
   *  current Chat. */
  open(target: ExternalConversationBot, opener: ConversationOpener): Promise<LinkableChat>
  /** The pull requests a bot conversation's work opened. */
  workLinks(link: ExternalConversationLink): Promise<ConnectorWorkLink[]>
  /** The bot's current agent and effective launch options, for switching an existing thread chat in place. */
  targetSelection?(botId: string): StructuredAgentSessionTargetSelection | null
  /** Captures whether an existing linked owner side chat was explicitly closed before delivery,
   *  returning a handle that safely republishes its tab (`activate: false`) once accepted. */
  prepareClosedTabReopen?(input: {
    key: ConversationKey
    botId: string
    sessionId: string
  }): ClosedTabReopenHandle | null
  /** Records a choice press on an item's Needs-you Slack card; null when the press isn't one. */
  pressItemAsk?(input: {
    botId: string
    link: Pick<
      ExternalConversationLink,
      'source' | 'externalId' | 'sessionId' | 'paneKey' | 'bot' | 'muted' | 'slackPlace'
    >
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
  message: Pick<ConversationOpener, 'asker' | 'memorySource'> &
    Pick<ConnectorMessage, 'choice'> & { deliveryId?: string },
  signal?: AbortSignal
): Promise<LinkableChat | Delivery> {
  if (!bots) {
    return refused('bot_not_found')
  }
  const refusal = bots.refusal(bot.botId)
  if (refusal) {
    return refused(refusal)
  }
  // A DM that ran in the bot's Chat, then given its own chat, opens one rather than keep the Chat.
  const found = findLink(store, key)
  // Ignore links owned by another bot so a moved connector opens this bot's own chat.
  const linked = found && (!found.link.bot || found.link.bot.botId === bot.botId) ? found : null
  if (message.deliveryId && isBotItemAskChoicePostId(message.choice)) {
    if (signal?.aborted) {
      return refused('connectors_disabled')
    }
    if (bot.kind === 'bot' && linked && bots.pressItemAsk) {
      const pressed = await bots.pressItemAsk({
        botId: bot.botId,
        link: linked.link,
        deliveryId: message.deliveryId,
        choice: message.choice!,
        ...(message.asker ? { asker: message.asker } : {})
      })
      if (pressed) {
        return pressed
      }
    }
    return refused('prompt_unsupported')
  }
  if (bot.kind === 'bot' && linked && linked.link.bot?.kind !== 'bot-chat') {
    const readTarget = bots.targetSelection
    return {
      ...linkedChat(linked.workspace.worktreeId, linked.link),
      ...(readTarget
        ? {
            botSwitch: {
              resolve: (record) => {
                const target = readTarget(bot.botId)
                const link = findLink(store, key)?.link
                // Links written before agentSwitchFence existed fall back to comparing provider with link.agent.
                const handSwitched =
                  record.providerSwitchedAtFence !== undefined &&
                  (link?.agentSwitchFence !== undefined
                    ? record.providerSwitchedAtFence !== link.agentSwitchFence
                    : record.provider !== link?.agent)
                const picked =
                  target &&
                  record.provider !== target.agent &&
                  !handSwitched &&
                  record.stagedTargetSelection === undefined
                    ? target
                    : null
                if (picked && isNativeChatAgent(picked.agent)) {
                  const baseFence = record.providerSwitchedAtFence
                  writeLinkFact(
                    store,
                    key,
                    {
                      pendingAgentSwitch: {
                        agent: picked.agent,
                        ...(baseFence !== undefined ? { baseFence } : {})
                      }
                    },
                    linked.workspace
                  )
                } else if (
                  link?.pendingAgentSwitch &&
                  (record.providerSwitchedAtFence !== link.pendingAgentSwitch.baseFence ||
                    record.stagedTargetSelection?.agent === link.pendingAgentSwitch.agent)
                ) {
                  writeLinkFact(store, key, { pendingAgentSwitch: undefined }, linked.workspace)
                }
                return picked
              }
            }
          }
        : {})
    }
  }
  return { ...(await bots.open(bot, { key, ...message })), bot }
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

/** Ensures host once and captures a defensive reopen handle for an existing linked bot side chat. */
export async function prepareExistingBotClosedTabReopen(input: {
  store: ExternalConversationLinkStore
  bots: ConversationBots | undefined
  chatHost: ConversationChatHost | undefined
  key: ConversationKey
  chat: LinkableChat
  signal: AbortSignal
}): Promise<
  | { aborted: true }
  | {
      aborted: false
      chatHost: ConversationChatHost | undefined
      reopen: ClosedTabReopenHandle | null
    }
> {
  const { store, bots, chatHost, key, chat, signal } = input
  const linked = findLink(store, key)
  const existingBotSideChat =
    chat.bot?.kind === 'bot' &&
    linked?.link.bot?.kind === 'bot' &&
    linked.link.bot.botId === chat.bot.botId &&
    linked.link.sessionId === chat.sessionId
  if (!existingBotSideChat || !chat.bot || !bots?.prepareClosedTabReopen) {
    return { aborted: false, chatHost, reopen: null }
  }
  let resolvedChatHost = chatHost
  if (chatHost) {
    const ensured = await chatHost.ensure()
    if (signal.aborted) {
      return { aborted: true }
    }
    resolvedChatHost = {
      current: () => ensured ?? chatHost.current(),
      ensure: async () => ensured,
      onChanged: chatHost.onChanged
    }
  }
  try {
    const reopen =
      bots.prepareClosedTabReopen({
        key,
        botId: chat.bot.botId,
        sessionId: chat.sessionId
      }) ?? null
    return { aborted: false, chatHost: resolvedChatHost, reopen }
  } catch (error) {
    console.warn('[connectors] preparing closed bot tab reopen failed', {
      sessionId: chat.sessionId,
      error
    })
    return { aborted: false, chatHost: resolvedChatHost, reopen: null }
  }
}

export async function reopenClosedBotTabSafely(
  handle: ClosedTabReopenHandle | null,
  sessionId: string
): Promise<void> {
  if (!handle) {
    return
  }
  try {
    await handle.reopen()
  } catch (error) {
    console.warn(
      '[connectors] reopening closed bot tab after accepted delivery failed; use `orca bot chats open` to restore it',
      { sessionId, error }
    )
  }
}

export function disposeClosedBotTabReopenSafely(
  handle: ClosedTabReopenHandle | null,
  sessionId: string
): void {
  if (!handle) {
    return
  }
  try {
    handle.dispose()
  } catch (error) {
    console.warn('[connectors] cleaning up closed bot tab reopen handle failed', {
      sessionId,
      error
    })
  }
}
