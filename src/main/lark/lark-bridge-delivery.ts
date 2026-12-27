// Outbound Card JSON 2.0 and file delivery helpers for LarkBridge.
import type {
  ConnectorAsker,
  ConnectorContextItem
} from '../../shared/connectors/connector-cloud-contract'
import { localConnectorContextItem } from '../local-connectors/admission'
import type { LarkBridgeDeps } from './lark-bridge-types'
import { buildNoteCard, buildStatusCard, type LarkCard2 } from './lark-cards'
import type { LarkTurnActivityState } from './lark-turn-progress'
import { isLarkQuotaExceededError, isLarkTransientError, LarkApiError } from './lark-http-transport'
import { larkMentionNote } from './lark-mentions'
import {
  larkConversationExternalId,
  parseLarkConversationExternalId,
  parseLarkOwnerOpenIdContainer
} from './lark-message-text'
import type { LarkRestClient } from './lark-rest-client'
import { larkClientForInstallation } from './lark-role-now'
import type { LarkRoutedMessage } from './lark-router'
import { isLarkPermanentSendFailure, isLarkSendPermissionError } from './lark-send-permission'
import type { LarkStateStore } from './lark-state-store'

export type LarkDeliveryTarget = {
  appId: string
  botName: string
  chatId: string
  receiveIdType?: 'chat_id' | 'open_id'
  replyToMessageId?: string
  /** Answered instead when `replyToMessageId` was recalled. */
  latestMessageId?: string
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

const isLarkMessageRecalled = (error: unknown): boolean =>
  error instanceof LarkApiError && error.code === 230011

const CONTENT_PATH = /^\/open-apis\/im\/v1\/(?:messages\/[^/]+\/reply|files)$/

// 230022 sensitive content; 230025 too long; 230028 failed the company's data-loss audit.
const REFUSED_WORDS_CODES = new Set([230022, 230025, 230028])

/** Lark refuses the words: for good with a code above, or its gateway (`sleep 70` as inline code) with an empty 403. */
export const isLarkTextRefusal = (error: unknown): boolean =>
  error instanceof LarkApiError &&
  ((REFUSED_WORDS_CODES.has(error.code ?? 0) && isLarkPermanentSendFailure(error)) ||
    (error.httpStatus === 403 && error.apiMessage === '' && CONTENT_PATH.test(error.path)))

const isReplyInThreadRejection = (error: unknown): boolean =>
  error instanceof LarkApiError &&
  !isLarkTransientError(error) &&
  error.httpStatus >= 400 &&
  error.httpStatus < 500 &&
  error.httpStatus !== 401 &&
  !isLarkCardContentRefusal(error)

type ThreadFallbackSet = {
  has: (key: string) => boolean
  add: (key: string) => unknown
}

/** Prefers reply_in_thread; turns threads off for the chat only once a plain reply to the same root succeeds. */
export async function replyPreferringThread<T>(
  reply: (inThread: boolean) => Promise<T>,
  replyInThreadDisabled: ThreadFallbackSet | undefined,
  appId: string,
  chatId: string,
  handlesTextRefusal = false
): Promise<T> {
  const key = chatKey(appId, chatId)
  if (replyInThreadDisabled?.has(key)) {
    return reply(false)
  }
  try {
    return await reply(true)
  } catch (error) {
    if (!isReplyInThreadRejection(error) || (handlesTextRefusal && isLarkTextRefusal(error))) {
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
  replyInThreadDisabled?: Set<string>
  uuid?: string
  /** The caller sends refused words another way, so no plain reply is tried with them. */
  handlesTextRefusal?: boolean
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
  if (!replyToMessageId) {
    return client.sendMessage({
      receiveIdType: target.receiveIdType ?? 'chat_id',
      receiveId: target.chatId,
      msgType,
      content,
      uuid: options.uuid
    })
  }
  const replyTo = (messageId: string) =>
    replyPreferringThread(
      (replyInThread) =>
        client.replyMessage({ messageId, msgType, content, replyInThread, uuid: options.uuid }),
      options.replyInThreadDisabled,
      target.appId,
      target.chatId,
      options.handlesTextRefusal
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

export async function openLarkGroupThread(
  client: LarkRestClient,
  routed: LarkRoutedMessage,
  disabledChats: Set<string>,
  isCurrent?: () => boolean
): Promise<{ threadId: string; statusMessageId?: string }> {
  const replyInThreadDisabled: ThreadFallbackSet = isCurrent
    ? {
        has: (key) => disabledChats.has(key),
        add: (key) => {
          if (isCurrent()) {
            disabledChats.add(key)
          }
        }
      }
    : disabledChats
  const initialContainerId = routed.event.threadId ?? routed.event.messageId
  const provisionalExternalId = larkConversationExternalId(routed.app.appId, initialContainerId)
  const buildInitialCard = (externalId: string) =>
    buildStatusCard({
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
  ).catch((error: unknown) => {
    // The message still starts; its saved answer goes out once the quota pause ends.
    if (!isLarkQuotaExceededError(error)) {
      throw error
    }
    return { messageId: '', threadId: undefined }
  })
  const threadId = routed.event.threadId ?? res.threadId ?? routed.event.messageId
  const statusMessageId = res.messageId || undefined
  // Patch the initial card immediately when the platform minted a distinct threadId so Stop matches at t=0.
  if (statusMessageId && threadId !== initialContainerId && (!isCurrent || isCurrent())) {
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

/** Reports a failed dispatch only while the app is still bound to the installation that owned it, and always rethrows. */
export async function reportLarkDispatchFailure(
  deps: Pick<LarkBridgeDeps, 'getClient' | 'getInstallationId' | 'onSendOutcome'>,
  clearAckReaction: (appId: string, messageIds: string[]) => Promise<void>,
  routed: LarkRoutedMessage,
  error: unknown
): Promise<never> {
  const client = larkClientForInstallation(deps, routed.app)
  if (client) {
    const { appId } = routed.app
    if (isLarkSendPermissionError(error)) {
      deps.onSendOutcome?.(appId, 'missing_permission')
    } else {
      await notifyLarkDispatchFailed(client, routed.event.messageId)
    }
    await clearAckReaction(appId, [routed.event.messageId])
  }
  throw error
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
