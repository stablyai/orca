// Outbound Card JSON 2.0 and file delivery helpers for LarkBridge.
import type {
  ConnectorAsker,
  ConnectorPrompt
} from '../../shared/connectors/connector-cloud-contract'
import { buildPromptCard, buildStatusCard, prepareAnswerDelivery } from './lark-cards'
import { LarkApiError } from './lark-http-transport'
import { larkConversationExternalId } from './lark-message-text'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkPendingPrompt, LarkRoutedMessage } from './lark-router'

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

export function buildConnectorAsker(routed: LarkRoutedMessage): ConnectorAsker {
  return {
    userId: routed.event.senderOpenId,
    ...(routed.senderName ? { name: routed.senderName } : {}),
    role: routed.role,
    text: routed.text,
    place: { kind: routed.isGroup ? 'channel' : 'direct_message', id: routed.event.chatId },
    context: routed.teammateContext.map((line) => ({
      kind: 'no_access' as const,
      userId: line.userId,
      ...(line.name ? { name: line.name } : {}),
      text: line.text
    }))
  }
}

export async function releaseTurnSlot(
  turns: Map<string, ActiveLarkTurnUi[]>,
  client: LarkRestClient,
  externalId: string,
  turn: ActiveLarkTurnUi,
  mergeIntoRunning: boolean
): Promise<void> {
  const queue = turns.get(externalId)
  const idx = queue ? queue.indexOf(turn) : -1
  if (queue && idx !== -1) {
    queue.splice(idx, 1)
  }
  const running = mergeIntoRunning ? queue?.at(-1) : undefined
  if (running) {
    running.deliveryIds.push(...turn.deliveryIds)
    if (turn.statusMessageId) {
      running.statusMessageId = turn.statusMessageId
      running.lastPatchedAt = turn.lastPatchedAt
    }
    return
  }
  if (queue && queue.length === 0) {
    turns.delete(externalId)
  }
  if (turn.statusMessageId) {
    await client.deleteMessage(turn.statusMessageId).catch(() => undefined)
    turn.statusMessageId = undefined
  }
}

/** Recalls only the answered turn's card: once that turn has ended, the queue head is the
 * next turn, whose card and Stop button must stay until its own answer arrives. */
export async function recallAnsweredTurnCards(
  turns: Map<string, ActiveLarkTurnUi[]>,
  client: LarkRestClient,
  externalId: string,
  deliveryIds: readonly string[]
): Promise<void> {
  const answered = new Set(deliveryIds)
  // Copy the queue and clear each card before awaiting: a turn-ended can shift it meanwhile.
  for (const turn of Array.from(turns.get(externalId) ?? [])) {
    const cardId = turn.statusMessageId
    if (cardId && turn.deliveryIds.some((id) => answered.has(id))) {
      turn.statusMessageId = undefined
      await client.deleteMessage(cardId).catch(() => undefined)
    }
  }
}

const chatKey = (appId: string, chatId: string): string => `${appId}:${chatId}`

const isReplyInThreadRejection = (error: unknown): boolean =>
  error instanceof LarkApiError &&
  error.httpStatus >= 400 &&
  error.httpStatus < 500 &&
  error.httpStatus !== 429 &&
  error.httpStatus !== 401

/** Delivers a card/file, falling back from reply_in_thread when rejected, and throwing on transient errors. */
export async function deliverLarkMessage(
  client: LarkRestClient,
  target: LarkDeliveryTarget,
  msgType: 'interactive' | 'file',
  content: Record<string, unknown>,
  options: { replyInThreadDisabled?: Set<string>; uuid?: string } = {}
): Promise<{ messageId: string }> {
  if (!target.isGroup || !target.replyToMessageId) {
    return client.sendMessage({
      receiveIdType: 'chat_id',
      receiveId: target.chatId,
      msgType,
      content,
      uuid: options.uuid
    })
  }
  const key = chatKey(target.appId, target.chatId)
  const useThread = !(options.replyInThreadDisabled?.has(key) ?? false)
  if (useThread) {
    try {
      return await client.replyMessage({
        messageId: target.replyToMessageId,
        msgType,
        content,
        replyInThread: true,
        uuid: options.uuid
      })
    } catch (error) {
      if (!isReplyInThreadRejection(error)) {
        throw error
      }
      options.replyInThreadDisabled?.add(key)
      console.warn('[lark-bridge] reply_in_thread rejected; falling back to plain reply', {
        appId: target.appId,
        chatId: target.chatId,
        code: error instanceof LarkApiError ? error.code : null
      })
    }
  }
  return client.replyMessage({
    messageId: target.replyToMessageId,
    msgType,
    content,
    replyInThread: false,
    uuid: options.uuid
  })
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
  const key = chatKey(routed.app.appId, routed.event.chatId)
  const useThread = !replyInThreadDisabled.has(key)
  let res: { messageId: string; threadId?: string }
  if (useThread) {
    try {
      res = await client.replyMessage({
        messageId: routed.event.messageId,
        msgType: 'interactive',
        content: buildInitialCard(provisionalExternalId),
        replyInThread: true
      })
    } catch (error) {
      if (!isReplyInThreadRejection(error)) {
        throw error
      }
      replyInThreadDisabled.add(key)
      console.warn('[lark-bridge] reply_in_thread rejected; falling back to plain reply', {
        appId: routed.app.appId,
        chatId: routed.event.chatId,
        code: error instanceof LarkApiError ? error.code : null
      })
      res = await client.replyMessage({
        messageId: routed.event.messageId,
        msgType: 'interactive',
        content: buildInitialCard(provisionalExternalId),
        replyInThread: false
      })
    }
  } else {
    res = await client.replyMessage({
      messageId: routed.event.messageId,
      msgType: 'interactive',
      content: buildInitialCard(provisionalExternalId),
      replyInThread: false
    })
  }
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

export async function postLarkPromptCard(
  client: LarkRestClient,
  turn: ActiveLarkTurnUi,
  externalId: string,
  prompt: ConnectorPrompt,
  replyInThreadDisabled: Set<string>
): Promise<LarkPendingPrompt | null> {
  if (prompt.kind === 'unsupported') {
    return null
  }
  const title =
    prompt.kind === 'approval' ? `Approve ${prompt.tool}` : (prompt.header ?? 'Question')
  const body = prompt.kind === 'approval' ? (prompt.summary ?? '') : prompt.question
  const card = buildPromptCard({
    promptId: prompt.promptId,
    kind: prompt.kind,
    title,
    body,
    options: prompt.options.map((opt) => ({
      id: opt.id,
      label: opt.label,
      style:
        opt.id === 'allow' || opt.id === 'approve' ? ('primary' as const) : ('default' as const)
    })),
    footerText: turn.botName
  })
  const sent = await deliverLarkMessage(client, turn, 'interactive', card, {
    replyInThreadDisabled
  }).catch(() => null)
  return sent?.messageId
    ? {
        appId: turn.appId,
        externalId,
        promptId: prompt.promptId,
        kind: prompt.kind,
        title,
        openMessageId: sent.messageId,
        ownerOnly: prompt.kind === 'approval' || prompt.raisedBy === 'orca'
      }
    : null
}

/** Delivers a final answer card (or >24KB summary + reply.md); throws on failure so the outbox retries. */
export async function deliverLarkAnswer(
  client: LarkRestClient,
  target: LarkDeliveryTarget,
  markdown: string,
  footerText: string,
  options: { replyInThreadDisabled: Set<string>; uuid?: string }
): Promise<void> {
  const delivery = prepareAnswerDelivery({ markdown, footerText })
  if (delivery.mode === 'card') {
    await deliverLarkMessage(client, target, 'interactive', delivery.card, options)
    return
  }
  await deliverLarkMessage(client, target, 'interactive', delivery.summaryCard, {
    replyInThreadDisabled: options.replyInThreadDisabled,
    uuid: options.uuid ? `${options.uuid}:card` : undefined
  })
  const uploaded = await client.uploadFile({
    fileName: delivery.fileName,
    fileType: 'stream',
    bytes: delivery.fileBytes
  })
  if (!uploaded.fileKey) {
    throw new Error('Lark file upload returned no file key')
  }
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
  const text = 'Something went wrong and I could not start on this. Please send it again.'
  return replyLarkText(client, messageId, text)
}

/** Best effort: a notice that cannot be posted is dropped. */
export async function replyLarkText(
  client: LarkRestClient | null | undefined,
  messageId: string,
  text: string
): Promise<void> {
  await client
    ?.replyMessage({
      messageId,
      msgType: 'text',
      content: JSON.stringify({ text }),
      replyInThread: false
    })
    .catch(() => undefined)
}
