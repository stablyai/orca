// Outbound Card JSON 2.0 and file delivery helpers for LarkBridge.
import type {
  ConnectorAsker,
  ConnectorContextItem
} from '../../shared/connectors/connector-cloud-contract'
import {
  DEFAULT_LARK_GROUP_REPLY_MODE,
  type LarkGroupReplyMode
} from '../../shared/connector-bot-lark-contract'
import { localConnectorContextItem } from '../local-connectors/admission'
import { effectiveLarkGroupReplyMode } from './lark-group-reply-mode'
import {
  LARK_WORKING_STATUS_TEXT,
  buildNoteCard,
  buildStatusCard,
  type LarkCard2
} from './lark-cards'
import type { LarkTurnActivityState } from './lark-turn-progress'
import { isLarkTransientError, LarkApiError } from './lark-http-transport'
import { larkMentionNote } from './lark-mentions'
import {
  larkConversationExternalId,
  parseLarkConversationExternalId,
  parseLarkOwnerOpenIdContainer
} from './lark-message-text'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage } from './lark-router'
import type { LarkStateStore } from './lark-state-store'

export type LarkDeliveryTarget = {
  appId: string
  botName: string
  chatId: string
  receiveIdType?: 'chat_id' | 'open_id'
  replyToMessageId?: string
  replyMode?: LarkGroupReplyMode
  recordSentMessage?: (messageId: string) => void
  isGroup: boolean
}

export type ActiveLarkTurnUi = LarkDeliveryTarget &
  LarkTurnActivityState & {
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
  const ownerOpenId = parseLarkOwnerOpenIdContainer(parsed.containerId)
  if (ownerOpenId) {
    return { appId, botName, chatId: ownerOpenId, receiveIdType: 'open_id', isGroup: false }
  }
  const thread = stateStore.findThread(appId, { threadId: parsed.containerId })
  if (!thread) {
    return { appId, botName, chatId: parsed.containerId, isGroup: false }
  }
  const replyMode = effectiveLarkGroupReplyMode(thread.replyMode, thread.threadId)
  return {
    appId,
    botName,
    chatId: thread.chatId,
    replyToMessageId: replyMode === 'main_chat' ? thread.threadId : thread.rootMessageId,
    replyMode,
    recordSentMessage: mainChatReplyRecorder(stateStore, appId, thread.threadId, replyMode),
    isGroup: true
  }
}

export function mainChatReplyRecorder(
  stateStore: LarkStateStore,
  appId: string,
  containerId: string | undefined,
  replyMode: LarkGroupReplyMode | undefined
): ((messageId: string) => void) | undefined {
  if (replyMode !== 'main_chat' || !containerId) {
    return undefined
  }
  return (messageId: string) => stateStore.recordThreadReplyMessage(appId, containerId, messageId)
}

export function buildConnectorAsker(
  routed: LarkRoutedMessage,
  options?: { context?: ConnectorContextItem[]; senderName?: string; note?: string }
): ConnectorAsker {
  const name = options?.senderName ?? routed.senderName
  const tagged = larkMentionNote(routed.event, routed.app.botOpenId)
  const note = [tagged, options?.note].filter(Boolean).join('\n')
  return {
    userId: routed.event.senderOpenId,
    ...(name ? { name } : {}),
    role: routed.role,
    ...(routed.via ? { via: routed.via } : {}),
    ...(routed.event.senderType === 'user' ? {} : { app: true as const }),
    text: routed.text,
    place: { kind: routed.isGroup ? 'channel' : 'direct_message', id: routed.event.chatId },
    context:
      options?.context ??
      routed.teammateContext.map((line) => localConnectorContextItem(line, null)),
    ...(note ? { note } : {})
  }
}

const chatKey = (appId: string, chatId: string): string => `${appId}:${chatId}`

// Lark's "Failed to create card content": the same card is refused on every retry.
export const isLarkCardContentRefusal = (error: unknown): boolean =>
  error instanceof LarkApiError && error.code === 230099

const isReplyInThreadRejection = (error: unknown): boolean =>
  error instanceof LarkApiError &&
  !isLarkTransientError(error) &&
  error.httpStatus >= 400 &&
  error.httpStatus < 500 &&
  error.httpStatus !== 401 &&
  !isLarkCardContentRefusal(error)

/** Prefers reply_in_thread; turns threads off for the chat only once a plain reply to the same root succeeds. */
export async function replyPreferringThread<T>(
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
  msgType: 'interactive' | 'file' | 'image' | 'text',
  content: Record<string, unknown>,
  options: { replyInThreadDisabled?: Set<string>; uuid?: string } = {}
): Promise<{ messageId: string }> {
  const replyToMessageId = target.replyToMessageId
  if (!target.isGroup || !replyToMessageId) {
    return client.sendMessage({
      receiveIdType: target.receiveIdType ?? 'chat_id',
      receiveId: target.chatId,
      msgType,
      content,
      uuid: options.uuid
    })
  }
  if (target.replyMode === 'main_chat') {
    const sent = await client.replyMessage({
      messageId: replyToMessageId,
      msgType,
      content,
      replyInThread: false,
      uuid: options.uuid
    })
    target.recordSentMessage?.(sent.messageId)
    return sent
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
  replyInThreadDisabled: Set<string>,
  replyMode: LarkGroupReplyMode = DEFAULT_LARK_GROUP_REPLY_MODE,
  onOpened?: (threadId: string, statusMessageId?: string) => void
): Promise<{ threadId: string; statusMessageId?: string }> {
  const initialContainerId = routed.event.threadId ?? routed.event.messageId
  const provisionalExternalId = larkConversationExternalId(routed.app.appId, initialContainerId)
  const buildInitialCard = (externalId: string) =>
    buildStatusCard({
      statusText: LARK_WORKING_STATUS_TEXT,
      canStop: true,
      stopValue: { action: 'stop', externalId }
    })
  const res =
    replyMode === 'main_chat' && !routed.event.threadId
      ? await client.replyMessage({
          messageId: routed.event.messageId,
          msgType: 'interactive',
          content: buildInitialCard(provisionalExternalId),
          replyInThread: false
        })
      : await replyPreferringThread(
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
  const threadId = routed.event.threadId ?? res.threadId ?? routed.event.messageId
  const statusMessageId = res.messageId || undefined
  onOpened?.(threadId, statusMessageId)
  // Patch the initial card immediately when the platform minted a distinct threadId so Stop matches at t=0.
  if (statusMessageId && threadId !== initialContainerId) {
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
    statusCardMessageId?: string
  } = {}
): Promise<string | undefined> {
  if (options.updateStatusCard && (await options.updateStatusCard(card))) {
    return options.statusCardMessageId
  }
  const sent = await deliverLarkMessage(client, target, 'interactive', card, {
    replyInThreadDisabled: options.replyInThreadDisabled,
    uuid: options.uuid
  })
  return sent.messageId || undefined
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
