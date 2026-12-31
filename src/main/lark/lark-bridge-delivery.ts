// Outbound Card JSON 2.0 and file delivery helpers for LarkBridge.
import type {
  ConnectorAsker,
  ConnectorContextItem
} from '#shared/connectors/connector-cloud-contract'
import { localConnectorContextItem } from '../local-connectors/admission'
import { canIncludeLocalGroupAttachments } from '../local-connectors/sender-role'
import { buildNoteCard, buildStatusCard, type LarkCard2 } from './lark-cards'
import { isLarkStreamConversation, isLarkStreamMessage } from './lark-group-stream'
import type { LarkTurnActivityState } from './lark-turn-progress'
import { isLarkQuotaExceededError, isLarkTransientError, LarkApiError } from './lark-http-transport'
import { larkMentionNote } from './lark-mentions'
import {
  larkConversationExternalId,
  parseLarkConversationExternalId,
  parseLarkOwnerOpenIdContainer
} from './lark-message-text'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage } from './lark-router'
import type { LarkBufferedLine } from './lark-router-types'
import { isLarkPermanentSendFailure, isLarkQuoteRefusal } from './lark-send-permission'
import type { LarkStateStore } from './lark-state-store'

const MAX_UNQUOTED_IDS = 20

export type LarkDeliveryTarget = {
  appId: string
  botName: string
  chatId: string
  receiveIdType?: 'chat_id' | 'open_id'
  replyToMessageId?: string
  /** Answered instead when `replyToMessageId` was recalled. */
  latestMessageId?: string
  isGroup: boolean
  /** Quotes `replyToMessageId` in the group's stream, never in a thread. */
  inStream?: true
  /** Keeps a message sent there without its quote, as only a quote says which chain it is of. */
  onUnquoted?: (messageId: string) => void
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
  externalId: string,
  /** The requests it answers: the stream holds several, so the newest of them is quoted. */
  requests: readonly string[] = []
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
  if (thread && isLarkStreamConversation(stateStore, externalId)) {
    const asked = requests.findLast((id) => id.startsWith('om_'))
    const replyToMessageId = asked ?? thread.latestMessageId ?? thread.rootMessageId
    return {
      appId,
      botName,
      chatId: thread.chatId,
      replyToMessageId,
      isGroup: true,
      inStream: true,
      onUnquoted: (messageId) => {
        const now = stateStore.findThread(appId, { threadId: thread.threadId }) ?? thread
        const unquotedIds = [...(now.unquotedIds ?? []), messageId].slice(-MAX_UNQUOTED_IDS)
        stateStore.upsertThread({ ...now, unquotedIds })
      }
    }
  }
  return thread
    ? {
        appId,
        botName,
        chatId: thread.chatId,
        replyToMessageId: thread.rootMessageId,
        latestMessageId: thread.latestMessageId,
        isGroup: !thread.direct
      }
    : { appId, botName, chatId: parsed.containerId, isGroup: false }
}

export const larkPlaceKind = (isGroup: boolean | undefined, inStream: boolean) =>
  isGroup ? (inStream ? 'group_message' : 'channel') : 'direct_message'

export const larkTeammateItems = (
  { bot, app, event, teammateContext }: LarkRoutedMessage,
  lines: readonly LarkBufferedLine[] = teammateContext
): ConnectorContextItem[] =>
  lines.map((line) => {
    const mayAsk = canIncludeLocalGroupAttachments(
      bot,
      'lark',
      app.appId,
      app.ownerOpenId,
      event.chatId,
      line.userId
    )
    return localConnectorContextItem(line, mayAsk ? 'member' : null)
  })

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
    place: {
      kind: larkPlaceKind(routed.isGroup, isLarkStreamMessage(routed)),
      id: routed.event.chatId
    },
    context: options?.context ?? larkTeammateItems(routed),
    ...(note ? { note } : {})
  }
}

const chatKey = (appId: string, chatId: string): string => `${appId}:${chatId}`

// Lark's "Failed to create card content": the same card is refused on every retry.
export const isLarkCardContentRefusal = (error: unknown): boolean =>
  error instanceof LarkApiError && error.code === 230099

export const isLarkMessageTypeRefusal = (error: unknown): boolean =>
  error instanceof LarkApiError && error.code === 230054

const isLarkMessageRecalled = (error: unknown): boolean =>
  error instanceof LarkApiError && error.code === 230011

const CONTENT_PATH = /^\/open-apis\/im\/v1\/(?:messages\/[^/]+\/reply|files)$/

// 230022 sensitive content; 230025 too long; 230028 failed the company's data-loss audit.
const REFUSED_WORDS_CODES = new Set([230022, 230025, 230028])

/** Lark refuses the words: for good with a code above, or its gateway (`sleep 70` as inline code) with an empty 403. */
export const isLarkTextRefusal = (error: unknown, plain = false): boolean =>
  error instanceof LarkApiError &&
  ((REFUSED_WORDS_CODES.has(error.code ?? 0) && isLarkPermanentSendFailure(error)) ||
    (error.httpStatus === 403 &&
      error.apiMessage === '' &&
      (CONTENT_PATH.test(error.path) ||
        (plain && error.code === null && error.path === '/open-apis/im/v1/messages'))))

export const isLarkPlainReplyRefusal = (error: unknown): boolean =>
  isLarkTextRefusal(error) || isLarkMessageTypeRefusal(error)

const isReplyInThreadRejection = (error: unknown): boolean =>
  error instanceof LarkApiError &&
  !isLarkTransientError(error) &&
  error.httpStatus >= 400 &&
  error.httpStatus < 500 &&
  error.httpStatus !== 401 &&
  !isLarkCardContentRefusal(error)

/** Prefers reply_in_thread; turns threads off for the chat only once a plain reply to the same root succeeds.
 *  An `isFinal` refusal is not tried again. */
export async function replyPreferringThread<T>(
  reply: (inThread: boolean) => Promise<T>,
  replyInThreadDisabled: Set<string> | undefined,
  appId: string,
  chatId: string,
  isFinal: (error: unknown) => boolean = () => false
): Promise<T> {
  const key = chatKey(appId, chatId)
  if (replyInThreadDisabled?.has(key)) {
    return reply(false)
  }
  try {
    return await reply(true)
  } catch (error) {
    if (!isReplyInThreadRejection(error) || isFinal(error)) {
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

type LarkSendOptions = {
  assertCurrent?: () => void
  replyInThreadDisabled?: Set<string>
  uuid?: string
  /** The caller sends refused words another way, so no plain reply is tried with them. */
  handlesTextRefusal?: boolean
  /** Only an opted-in plain send can fall back to a text notice on a 230054. */
  plain?: true
}

/** Delivers a card/file, falling back from reply_in_thread when rejected, and throwing on transient errors. */
export async function deliverLarkMessage(
  client: LarkRestClient,
  target: LarkDeliveryTarget,
  msgType: 'interactive' | 'file' | 'image' | 'text',
  content: Record<string, unknown>,
  options: LarkSendOptions = {}
): Promise<{ messageId: string; createTime?: string }> {
  const { replyToMessageId, latestMessageId } = target
  const { assertCurrent, uuid } = options
  const post = () => {
    assertCurrent?.()
    return client.sendMessage({
      receiveIdType: target.receiveIdType ?? 'chat_id',
      receiveId: target.chatId,
      msgType,
      content,
      uuid,
      assertCurrent
    })
  }
  const reply = (messageId: string, replyInThread: boolean) => {
    assertCurrent?.()
    return client.replyMessage({
      messageId,
      msgType,
      content,
      replyInThread,
      uuid,
      assertCurrent
    })
  }
  if (!replyToMessageId) {
    return post()
  }
  if (target.inStream) {
    return reply(replyToMessageId, false).catch(async (error: unknown) => {
      if (!isLarkQuoteRefusal(error)) {
        throw error
      }
      const sent = await post()
      target.onUnquoted?.(sent.messageId)
      return sent
    })
  }
  const replyTo = (messageId: string) =>
    replyPreferringThread(
      (replyInThread) => reply(messageId, replyInThread),
      options.replyInThreadDisabled,
      target.appId,
      target.chatId,
      options.plain
        ? isLarkPlainReplyRefusal
        : options.handlesTextRefusal
          ? isLarkTextRefusal
          : undefined
    )
  try {
    return await replyTo(replyToMessageId)
  } catch (error) {
    if (!isLarkMessageRecalled(error) || !latestMessageId || latestMessageId === replyToMessageId) {
      throw error
    }
    return replyTo(latestMessageId)
  }
}

/** Posts the first card of a thread the assistant was just asked in. */
export async function openLarkGroupThread(
  client: LarkRestClient,
  routed: LarkRoutedMessage,
  threadId: string,
  replyInThreadDisabled: Set<string>
): Promise<string | undefined> {
  const { messageId, chatId } = routed.event
  const { appId } = routed.app
  const stopValue = { action: 'stop', externalId: larkConversationExternalId(appId, threadId) }
  const content = buildStatusCard({ canStop: true, stopValue })
  const res = await replyPreferringThread(
    (replyInThread) =>
      client.replyMessage({ messageId, msgType: 'interactive', content, replyInThread }),
    replyInThreadDisabled,
    appId,
    chatId
  ).catch((error: unknown) => {
    // The message still starts; its saved answer goes out once the quota pause ends.
    if (!isLarkQuotaExceededError(error)) {
      throw error
    }
    return undefined
  })
  return res?.messageId || undefined
}

/** Updates the turn's status card in place when possible, otherwise sends a new interactive card. */
export async function deliverLarkCard(
  client: LarkRestClient,
  target: LarkDeliveryTarget,
  card: LarkCard2,
  options: LarkSendOptions & {
    updateStatusCard?: (card: LarkCard2) => Promise<boolean>
    statusCardMessageId?: string
  } = {}
): Promise<string | undefined> {
  if (options.updateStatusCard && (await options.updateStatusCard(card))) {
    return options.statusCardMessageId
  }
  const sent = await deliverLarkMessage(client, target, 'interactive', card, options)
  return sent.messageId || undefined
}

/** Best effort: the reaction's id, or null when Lark did not add it. */
export async function addLarkPickupReaction(
  client: LarkRestClient,
  appId: string,
  messageId: string
): Promise<string | null> {
  try {
    return (await client.addReaction(messageId, 'OnIt')).reactionId || null
  } catch (error) {
    // The quota pause logs itself once; every message fails until it ends.
    if (!isLarkQuotaExceededError(error)) {
      const cause =
        error instanceof LarkApiError
          ? { code: error.code, httpStatus: error.httpStatus }
          : { error }
      console.warn('[lark-bridge] pickup reaction failed', { appId, messageId, ...cause })
    }
    return null
  }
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
  text: string,
  /** Lark posts one note per id, however often it is sent. */
  uuid?: string
): Promise<void> {
  await client
    ?.replyMessage({
      messageId,
      msgType: 'interactive',
      content: buildNoteCard(text),
      replyInThread: false,
      uuid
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
