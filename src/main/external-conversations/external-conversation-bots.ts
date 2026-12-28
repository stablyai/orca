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
import {
  linkedChat,
  type LinkableChat,
  type PendingSwitchCommitHandle
} from './external-conversation-chat-delivery'
import {
  claimPendingSwitchOwner,
  findLink,
  invalidatePendingSwitchOwner,
  isPendingSwitchOwner,
  releasePendingSwitchOwner,
  type ExternalConversationLinkStore
} from './external-conversation-links'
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
                  const marker = {
                    agent: picked.agent,
                    ...(baseFence !== undefined ? { baseFence } : {})
                  }
                  return {
                    selection: picked,
                    commitPending: createPendingSwitchCommit(
                      store,
                      key,
                      linked.link.sessionId,
                      bot.botId,
                      marker
                    )
                  }
                }
                if (
                  link?.pendingAgentSwitch &&
                  (record.providerSwitchedAtFence !== link.pendingAgentSwitch.baseFence ||
                    record.stagedTargetSelection?.agent === link.pendingAgentSwitch.agent)
                ) {
                  return {
                    selection: null,
                    commitPending: createPendingSwitchClear(
                      store,
                      key,
                      linked.link.sessionId,
                      bot.botId,
                      { ...link.pendingAgentSwitch }
                    )
                  }
                }
                return { selection: picked }
              }
            }
          }
        : {})
    }
  }
  return { ...(await bots.open(bot, { key, ...message })), bot }
}

type PendingAgentSwitch = NonNullable<ExternalConversationLink['pendingAgentSwitch']>

function samePendingSwitch(
  left: ExternalConversationLink['pendingAgentSwitch'],
  right: ExternalConversationLink['pendingAgentSwitch']
): boolean {
  return left?.agent === right?.agent && left?.baseFence === right?.baseFence
}

function matchesBotThread(
  link: ExternalConversationLink,
  sessionId: string,
  botId: string
): boolean {
  return link.sessionId === sessionId && link.bot?.kind === 'bot' && link.bot.botId === botId
}

/** Persists a pending switch marker at admission with token-owned rollback, settlement release, and partial-write compensation. */
function createPendingSwitchCommit(
  store: ExternalConversationLinkStore,
  key: ConversationKey,
  sessionId: string,
  botId: string,
  marker: PendingAgentSwitch
): () => PendingSwitchCommitHandle | undefined {
  return () => {
    const current = findLink(store, key)
    if (!current || !matchesBotThread(current.link, sessionId, botId)) {
      return undefined
    }
    const priorSwitch = current.link.pendingAgentSwitch
      ? { ...current.link.pendingAgentSwitch }
      : undefined
    if (samePendingSwitch(priorSwitch, marker)) {
      invalidatePendingSwitchOwner(store, key)
      return undefined
    }
    const token = claimPendingSwitchOwner(store, key)
    const release = () => {
      releasePendingSwitchOwner(store, key, token)
    }
    const undo = () => {
      if (!isPendingSwitchOwner(store, key, token)) {
        return
      }
      try {
        const latest = findLink(store, key)
        if (
          latest &&
          matchesBotThread(latest.link, sessionId, botId) &&
          samePendingSwitch(latest.link.pendingAgentSwitch, marker)
        ) {
          writeLinkFact(store, key, { pendingAgentSwitch: priorSwitch }, latest.workspace)
        }
      } finally {
        release()
      }
    }
    let written = false
    try {
      written = writeLinkFact(store, key, { pendingAgentSwitch: marker }, current.workspace, {
        keepPendingSwitchOwner: token
      })
    } catch (error) {
      try {
        undo()
      } catch (undoError) {
        console.warn('[connectors] compensating partial pending agent switch write failed', {
          sessionId,
          error: undoError
        })
      } finally {
        release()
      }
      throw error
    }
    if (!written) {
      release()
      return undefined
    }
    return { undo, release }
  }
}

/** Clears a stale pending switch marker at admission only if the binding and marker still match. */
function createPendingSwitchClear(
  store: ExternalConversationLinkStore,
  key: ConversationKey,
  sessionId: string,
  botId: string,
  expectedPending: PendingAgentSwitch
): () => undefined {
  return () => {
    const current = findLink(store, key)
    if (
      current &&
      matchesBotThread(current.link, sessionId, botId) &&
      samePendingSwitch(current.link.pendingAgentSwitch, expectedPending)
    ) {
      writeLinkFact(store, key, { pendingAgentSwitch: undefined }, current.workspace)
    }
    return undefined
  }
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
