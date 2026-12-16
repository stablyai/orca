// Outbound Card JSON 2.0 and file delivery helpers for LarkBridge.
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import type { ConnectorAsker } from '../../shared/connectors/connector-cloud-contract'
import { externalConversationTitle } from '../../shared/external-conversation-title'
import { localConnectorContextItem } from '../external-conversations/local-connector-admission'
import { buildNoteCard, buildStatusCard, prepareAnswerDelivery, type LarkCard2 } from './lark-cards'
import { LarkApiError } from './lark-http-transport'
import { larkConversationExternalId, parseLarkConversationExternalId } from './lark-message-text'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage } from './lark-router'
import type { LarkStateStore } from './lark-state-store'

export type LarkDeliveryTarget = {
  appId: string
  botName: string
  chatId: string
  replyToMessageId?: string
  isGroup: boolean
}

export type ActiveLarkTurnUi = LarkDeliveryTarget & {
  /** Delivery ids (inbound Lark message ids) of the messages this turn answers. */
  deliveryIds: string[]
  statusMessageId?: string
  lastPatchedAt: number
  startedAt: number
}

export function resolveLarkDeliveryTarget(
  stateStore: LarkStateStore,
  getBotNameForApp: (appId: string) => string,
  appId: string,
  externalId: string
): LarkDeliveryTarget | null {
  const parsed = parseLarkConversationExternalId(externalId)
  if (!parsed || parsed.appId !== appId) {
    return null
  }
  const botName = getBotNameForApp(appId)
  const thread = stateStore.findThread(appId, { threadId: parsed.containerId })
  return thread
    ? {
        appId,
        botName,
        chatId: thread.chatId,
        replyToMessageId: thread.rootMessageId,
        isGroup: true
      }
    : { appId, botName, chatId: parsed.containerId, isGroup: false }
}

export async function newLarkConversationTitle(
  routed: LarkRoutedMessage,
  client: LarkRestClient,
  text: string,
  locale: string
): Promise<string> {
  const chinese = /^zh(?:-|$)/i.test(locale.split('/').at(-1) ?? '')
  const { chatId, messageId, senderOpenId } = routed.event
  const opener = externalConversationTitle('lark', text)
  const join = (...parts: (string | undefined)[]) =>
    parts
      .map((part) => part?.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .join('•')
  // Names are optional: failures in the lookup must not stop an inbound message.
  const lookup = (read: () => Promise<string | undefined>) =>
    withTimeout(
      Promise.resolve()
        .then(read)
        .catch(() => undefined),
      400,
      undefined
    )
  if (routed.isGroup) {
    const name = await lookup(() => client.getChatName(chatId, chinese ? 'zh_cn' : 'en_us'))
    return join(chinese ? '群聊' : 'Group chat', name, opener)
  }
  const name = await lookup(() => client.getMessageSenderName(messageId, senderOpenId))
  const fallback = [
    routed.senderName,
    routed.app.ownerOpenId === senderOpenId ? routed.app.ownerName : undefined,
    routed.bot.members.find(
      (member) =>
        member.source === 'lark' &&
        member.workspaceId === routed.app.appId &&
        member.id === senderOpenId
    )?.name
  ].find((candidate) => candidate?.trim() && candidate.trim() !== senderOpenId)
  return join(chinese ? '单聊' : 'DM', name ?? fallback ?? opener)
}

export function buildConnectorAsker(routed: LarkRoutedMessage): ConnectorAsker {
  return {
    userId: routed.event.senderOpenId,
    ...(routed.senderName ? { name: routed.senderName } : {}),
    role: routed.role,
    text: routed.text,
    place: { kind: routed.isGroup ? 'channel' : 'direct_message', id: routed.event.chatId },
    context: routed.teammateContext.map((line) => localConnectorContextItem(line, null))
  }
}

const chatKey = (appId: string, chatId: string): string => `${appId}:${chatId}`

const isReplyInThreadRejection = (error: unknown): boolean =>
  error instanceof LarkApiError &&
  error.httpStatus >= 400 &&
  error.httpStatus < 500 &&
  error.httpStatus !== 429 &&
  error.httpStatus !== 401

/** Prefers reply_in_thread; turns threads off for the chat only once a plain reply to the same root succeeds. */
async function replyPreferringThread<T>(
  reply: (inThread: boolean) => Promise<T>,
  replyInThreadDisabled: Set<string> | undefined,
  appId: string,
  chatId: string
): Promise<T> {
  const key = chatKey(appId, chatId)
  if (replyInThreadDisabled?.has(key)) {
    return reply(false)
  }
  try {
    return await reply(true)
  } catch (error) {
    if (!isReplyInThreadRejection(error)) {
      throw error
    }
    // The 4xx may come from the root message itself (recalled, deleted), which fails a plain reply too.
    const plain = await reply(false)
    replyInThreadDisabled?.add(key)
    console.warn('[lark-bridge] reply_in_thread rejected; falling back to plain reply', {
      appId,
      chatId,
      code: error instanceof LarkApiError ? error.code : null
    })
    return plain
  }
}

/** Delivers a card/file, falling back from reply_in_thread when rejected, and throwing on transient errors. */
export async function deliverLarkMessage(
  client: LarkRestClient,
  target: LarkDeliveryTarget,
  msgType: 'interactive' | 'file' | 'text',
  content: Record<string, unknown>,
  options: { replyInThreadDisabled?: Set<string>; uuid?: string } = {}
): Promise<{ messageId: string }> {
  const replyToMessageId = target.replyToMessageId
  if (!target.isGroup || !replyToMessageId) {
    return client.sendMessage({
      receiveIdType: 'chat_id',
      receiveId: target.chatId,
      msgType,
      content,
      uuid: options.uuid
    })
  }
  return replyPreferringThread(
    (replyInThread) =>
      client.replyMessage({
        messageId: replyToMessageId,
        msgType,
        content,
        replyInThread,
        uuid: options.uuid
      }),
    options.replyInThreadDisabled,
    target.appId,
    target.chatId
  )
}

export async function openLarkGroupThread(
  client: LarkRestClient,
  routed: LarkRoutedMessage,
  replyInThreadDisabled: Set<string>
): Promise<{ threadId: string; statusMessageId?: string }> {
  const provisionalExternalId = larkConversationExternalId(routed.app.appId, routed.event.messageId)
  const buildInitialCard = (externalId: string) =>
    buildStatusCard({
      statusText: 'Thinking…',
      botName: routed.bot.name,
      canStop: true,
      stopValue: { action: 'stop', externalId }
    })
  const res = await replyPreferringThread(
    (replyInThread) =>
      client.replyMessage({
        messageId: routed.event.messageId,
        msgType: 'interactive',
        content: buildInitialCard(provisionalExternalId),
        replyInThread
      }),
    replyInThreadDisabled,
    routed.app.appId,
    routed.event.chatId
  )
  const threadId = res.threadId ?? routed.event.messageId
  const statusMessageId = res.messageId || undefined
  // Patch the initial card immediately when the platform minted a distinct threadId so Stop matches at t=0.
  if (statusMessageId && threadId !== routed.event.messageId) {
    const canonicalExternalId = larkConversationExternalId(routed.app.appId, threadId)
    await client
      .patchCardMessage(statusMessageId, buildInitialCard(canonicalExternalId))
      .catch(() => undefined)
  }
  return { threadId, statusMessageId }
}

/** Updates the turn's status card in place when possible, otherwise sends a new interactive card. */
export async function deliverLarkCard(
  client: LarkRestClient,
  target: LarkDeliveryTarget,
  card: LarkCard2,
  options: {
    replyInThreadDisabled?: Set<string>
    uuid?: string
    updateStatusCard?: (card: LarkCard2) => Promise<boolean>
  } = {}
): Promise<void> {
  if (options.updateStatusCard && (await options.updateStatusCard(card))) {
    return
  }
  await deliverLarkMessage(client, target, 'interactive', card, {
    replyInThreadDisabled: options.replyInThreadDisabled,
    uuid: options.uuid
  })
}

/** Delivers a final answer card (or >24KB summary + reply.md); throws on failure so the outbox retries. */
export async function deliverLarkAnswer(
  client: LarkRestClient,
  target: LarkDeliveryTarget,
  markdown: string,
  footerText: string,
  options: {
    replyInThreadDisabled: Set<string>
    uuid?: string
    updateStatusCard?: (card: LarkCard2) => Promise<boolean>
  }
): Promise<void> {
  const delivery = prepareAnswerDelivery({ markdown, footerText })
  if (delivery.mode === 'card') {
    await deliverLarkCard(client, target, delivery.card, options)
    return
  }
  const uploaded = await client.uploadFile({
    fileName: delivery.fileName,
    fileType: 'stream',
    bytes: delivery.fileBytes
  })
  if (!uploaded.fileKey) {
    throw new Error('Lark file upload returned no file key')
  }
  await deliverLarkCard(client, target, delivery.summaryCard, {
    replyInThreadDisabled: options.replyInThreadDisabled,
    uuid: options.uuid ? `${options.uuid}:card` : undefined,
    updateStatusCard: options.updateStatusCard
  })
  await deliverLarkMessage(
    client,
    target,
    'file',
    { file_key: uploaded.fileKey },
    {
      replyInThreadDisabled: options.replyInThreadDisabled,
      uuid: options.uuid ? `${options.uuid}:file` : undefined
    }
  )
}

export function notifyLarkDispatchFailed(
  client: LarkRestClient | null | undefined,
  messageId: string
): Promise<void> {
  return replyLarkNote(client, messageId, "Couldn't start on this. Send it again.")
}

/** Best effort: posts a grey Card 2.0 system note; a notice that cannot be posted is dropped. */
export async function replyLarkNote(
  client: LarkRestClient | null | undefined,
  messageId: string,
  text: string
): Promise<void> {
  await client
    ?.replyMessage({
      messageId,
      msgType: 'interactive',
      content: buildNoteCard(text),
      replyInThread: false
    })
    .catch(() => undefined)
}

/** Best effort: a notice that cannot be posted is dropped; true when it was posted. */
export async function replyLarkText(
  client: LarkRestClient | null | undefined,
  messageId: string,
  text: string
): Promise<boolean> {
  return (
    (await client
      ?.replyMessage({
        messageId,
        msgType: 'text',
        content: JSON.stringify({ text }),
        replyInThread: false
      })
      .then(
        () => true,
        () => false
      )) ?? false
  )
}
