// Pinned start/send execution helpers for ExternalConversationSeam.
import { isBotAgent } from '../../shared/bot-types'
import { fetchAskerImages } from './connector-asker-images'
import { botChatFor } from './external-conversation-bots'
import { refusalOf } from './external-conversation-chain'
import * as chatHost from './external-conversation-chat'
import {
  linkedChat,
  type ChatDeliveries,
  type LinkableChat
} from './external-conversation-chat-delivery'
import type { GoneChats } from './external-conversation-gone-chats'
import type {
  ExternalConversationHost,
  ExternalConversationSeamDeps
} from './external-conversation-host'
import { recordLastTurn } from './external-conversation-last-turn'
import { pinnedOwnerRefusal, requirePinnedLink } from './external-conversation-links'
import { resumeRefusal } from './external-conversation-resume'
import {
  refused,
  type ConnectorMessage,
  type ConnectorRefusal,
  type ConnectorStartInput,
  type ConversationKey,
  type Delivery,
  type SeamSendOptions,
  type SeamStartOptions
} from './external-conversation-types'

export type SeamDeliveryContext = {
  deps: ExternalConversationSeamDeps
  chatDeliveries: ChatDeliveries
  goneChats: GoneChats
  noteLinked: (key: ConversationKey, worktreeId: string) => void
}

async function deliverToChat(
  ctx: SeamDeliveryContext,
  host: ExternalConversationHost,
  key: ConversationKey,
  chat: LinkableChat,
  message: ConnectorMessage & { deliveryId: string },
  signal: AbortSignal,
  refusal?: () => ConnectorRefusal | null
): Promise<Delivery> {
  const preBlocked = refusal?.()
  if (preBlocked) {
    return refused(preBlocked)
  }
  ctx.noteLinked(key, chat.worktreeId)
  // A bot's request (and any carried follow-ups) may list images; they go with its words.
  const agent = chatHost.sessionProviderOf(host.chat, chat.sessionId)
  const images = await fetchAskerImages(ctx.deps.askerImages, chat, key, message, signal, agent)
  if (signal.aborted) {
    return refused(refusalOf(signal))
  }
  const postImagesBlocked = refusal?.()
  if (postImagesBlocked) {
    return refused(postImagesBlocked)
  }
  const payload = {
    ...message,
    signal,
    ...(images.length > 0 ? { images } : {}),
    ...(refusal ? { refusal } : {})
  }
  const delivered = await ctx.chatDeliveries.deliver(host.chat, key, chat, payload)
  if (message.reply) {
    ctx.deps.replyAdmitted?.(chat.sessionId)
  }
  if (delivered.outcome !== 'refused' && !refusal?.()) {
    const loc = { worktreeId: chat.worktreeId, sshHostId: null }
    recordLastTurn(ctx.deps, key, 'conversation', loc)
  }
  return delivered
}

export async function runSeamStart(
  ctx: SeamDeliveryContext,
  host: ExternalConversationHost,
  key: ConversationKey,
  deliveryId: string,
  input: ConnectorStartInput,
  signal: AbortSignal,
  options?: SeamStartOptions
): Promise<Delivery> {
  const { agent, target, prompt, ...message } = input
  const payload = { ...message, text: prompt, deliveryId }
  const refusal = () =>
    pinnedOwnerRefusal(ctx.deps.store, key, options?.expectedBotId, target.botId)
  const blocked = refusal()
  if (blocked) {
    return refused(blocked)
  }
  const chat = isBotAgent(agent)
    ? await botChatFor(ctx.deps.store, host.bots, key, target, payload, signal)
    : refused('unsupported_agent')
  if ('outcome' in chat) {
    return chat
  }
  if (signal.aborted) {
    return refused(refusalOf(signal))
  }
  const postOpenBlocked = refusal()
  if (postOpenBlocked) {
    return refused(postOpenBlocked)
  }
  return deliverToChat(ctx, host, key, chat, payload, signal, refusal)
}

export async function runSeamSend(
  ctx: SeamDeliveryContext,
  host: ExternalConversationHost,
  key: ConversationKey,
  message: ConnectorMessage & { deliveryId: string },
  signal: AbortSignal,
  options?: SeamSendOptions
): Promise<Delivery> {
  const found = requirePinnedLink(ctx.deps.store, key, options)
  if ('outcome' in found) {
    return found
  }
  const refusal = () =>
    pinnedOwnerRefusal(ctx.deps.store, key, options?.expectedBotId, options?.expectedBotId)
  const chat = found.link.bot
    ? await botChatFor(ctx.deps.store, host.bots, key, found.link.bot, message, signal)
    : linkedChat(found.workspace.worktreeId, found.link)
  return ctx.goneChats.settle(
    key,
    'outcome' in chat
      ? chat
      : ((await resumeRefusal(message, host.chat, chat.sessionId, found)) ??
          (await deliverToChat(ctx, host, key, chat, message, signal, refusal)))
  )
}
