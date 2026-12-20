// Post handler and shared outbound delivery helpers for Feishu / Lark local chat actions.
import type {
  ConnectorActionArgs,
  ConnectorActionResponse
} from '../../shared/connector-action-contract'
import { USE_REPLY_REFUSAL, type LocalActionContext } from '../local-connectors/chat-actions'
import { prepareAnswerDelivery } from './lark-cards'
import { LarkApiError } from './lark-http-transport'
import { parseLarkConversationExternalId } from './lark-message-text'
import type { LarkMessageResult, LarkRestClient } from './lark-rest-client'
import { recordLarkSentReply } from './lark-topic-history'
import {
  getLarkMessage,
  matchesParsedWaking,
  resolveBotLarkClient,
  type LarkActionHost
} from './lark-action-context'
import {
  formatLarkMessageRef,
  larkActionUuid,
  mapLarkActionError,
  type ParsedLarkRef
} from './lark-action-refs'

const replyInThreadDisabled = new Set<string>()

export async function checkNotLarkWaking(
  host: LarkActionHost,
  client: LarkRestClient,
  dest: ParsedLarkRef,
  context: LocalActionContext
): Promise<Extract<ConnectorActionResponse, { ok: false }> | null> {
  const waking = context.wakingTarget
  if (!waking || waking.key.source !== 'lark') {
    return null
  }
  const parsed = parseLarkConversationExternalId(waking.key.externalId)
  if (!parsed || parsed.appId !== dest.appId) {
    return null
  }
  if (matchesParsedWaking(dest, parsed.containerId, host.stateStore, parsed.appId)) {
    return { ok: false, refusal: 'use_reply', message: USE_REPLY_REFUSAL }
  }
  if (dest.kind === 'message') {
    const msg = await getLarkMessage(client, dest.messageId).catch(() => null)
    if (matchesParsedWaking(dest, parsed.containerId, host.stateStore, parsed.appId, msg)) {
      return { ok: false, refusal: 'use_reply', message: USE_REPLY_REFUSAL }
    }
  }
  return null
}

async function resolveThreadRootId(
  host: LarkActionHost,
  client: LarkRestClient,
  appId: string,
  threadId: string
): Promise<string | null> {
  const known = host.stateStore.findThread(appId, { threadId })
  if (known?.rootMessageId) {
    return known.rootMessageId
  }
  const asc = await client.listMessages({
    containerId: threadId,
    containerIdType: 'thread',
    sortType: 'ByCreateTimeAsc',
    pageSize: 1
  })
  return asc.items[0]?.messageId ?? null
}

async function replyToMessage(
  client: LarkRestClient,
  appId: string,
  chatId: string,
  messageId: string,
  msgType: 'interactive' | 'file' | 'image',
  content: Record<string, unknown>,
  uuid: string | undefined
): Promise<LarkMessageResult> {
  const key = `${appId}:${chatId}`
  if (replyInThreadDisabled.has(key)) {
    return client.replyMessage({ messageId, msgType, content, replyInThread: false, uuid })
  }
  try {
    return await client.replyMessage({ messageId, msgType, content, replyInThread: true, uuid })
  } catch (error) {
    if (
      error instanceof LarkApiError &&
      error.httpStatus >= 400 &&
      error.httpStatus < 500 &&
      error.httpStatus !== 429 &&
      error.httpStatus !== 401
    ) {
      const plain = await client.replyMessage({
        messageId,
        msgType,
        content,
        replyInThread: false,
        uuid
      })
      replyInThreadDisabled.add(key)
      return plain
    }
    throw error
  }
}

export async function sendLarkToDestination(
  host: LarkActionHost,
  client: LarkRestClient,
  dest: ParsedLarkRef,
  msgType: 'interactive' | 'file' | 'image',
  content: Record<string, unknown>,
  uuid: string | undefined
): Promise<LarkMessageResult | Extract<ConnectorActionResponse, { ok: false }>> {
  if (dest.kind === 'chat') {
    return client.sendMessage({
      receiveIdType: 'chat_id',
      receiveId: dest.chatId,
      msgType,
      content,
      uuid
    })
  }
  if (dest.kind === 'user') {
    return client.sendMessage({
      receiveIdType: 'open_id',
      receiveId: dest.openId,
      msgType,
      content,
      uuid
    })
  }
  if (dest.kind === 'message') {
    return replyToMessage(client, dest.appId, dest.chatId, dest.messageId, msgType, content, uuid)
  }
  if (dest.kind === 'thread') {
    const rootId = await resolveThreadRootId(host, client, dest.appId, dest.threadId)
    if (!rootId) {
      return {
        ok: false,
        refusal: 'not_found',
        message: "Couldn't find the root message of that Feishu / Lark thread. Nothing sent."
      }
    }
    return replyToMessage(client, dest.appId, dest.chatId, rootId, msgType, content, uuid)
  }
  return {
    ok: false,
    refusal: 'invalid_args',
    message: 'Pass a Feishu / Lark chat, thread, message, or person ref. Nothing sent.'
  }
}

export function larkPostedRef(dest: ParsedLarkRef, sent: LarkMessageResult): string {
  const chatId =
    sent.chatId ||
    (dest.kind === 'user'
      ? `user:${dest.openId}`
      : dest.kind === 'workspace'
        ? 'workspace'
        : dest.chatId)
  const threadId =
    sent.threadId ?? (dest.kind === 'thread' || dest.kind === 'message' ? dest.threadId : undefined)
  return sent.messageId
    ? formatLarkMessageRef(dest.appId, chatId, sent.messageId, threadId)
    : `lark:${dest.appId}:${chatId}`
}

export async function handleLarkPost(
  host: LarkActionHost,
  dest: ParsedLarkRef,
  label: string,
  args: ConnectorActionArgs,
  context: LocalActionContext
): Promise<ConnectorActionResponse> {
  const resolved = resolveBotLarkClient(host, context.bot, dest.appId)
  if ('error' in resolved) {
    return { ok: false, refusal: 'not_connected', message: resolved.error }
  }
  const { client } = resolved
  const wakingRefusal = await checkNotLarkWaking(host, client, dest, context)
  if (wakingRefusal) {
    return wakingRefusal
  }
  const text = args.text?.trim()
  if (!text) {
    return {
      ok: false,
      refusal: 'invalid_args',
      message: 'Pass message text to post. Nothing sent.'
    }
  }
  try {
    const delivery = prepareAnswerDelivery({ markdown: text })
    if (delivery.mode === 'card') {
      const sent = await sendLarkToDestination(
        host,
        client,
        dest,
        'interactive',
        delivery.card,
        larkActionUuid(args.postId)
      )
      if ('ok' in sent) {
        return sent
      }
      recordLarkSentReply(sent.messageId, text)
      return { ok: true, result: { target: { ref: larkPostedRef(dest, sent), label } } }
    }
    const uploaded = await client.uploadFile({
      fileName: delivery.fileName,
      fileType: 'stream',
      bytes: delivery.fileBytes
    })
    if (!uploaded.fileKey) {
      return {
        ok: false,
        refusal: 'refused',
        message: 'Feishu / Lark refused the long-reply attachment. Nothing sent.'
      }
    }
    const cardSent = await sendLarkToDestination(
      host,
      client,
      dest,
      'interactive',
      delivery.summaryCard,
      larkActionUuid(args.postId, 'c')
    )
    if ('ok' in cardSent) {
      return cardSent
    }
    recordLarkSentReply(cardSent.messageId, text)
    await sendLarkToDestination(
      host,
      client,
      dest,
      'file',
      { file_key: uploaded.fileKey },
      larkActionUuid(args.postId, 'f')
    )
    return { ok: true, result: { target: { ref: larkPostedRef(dest, cardSent), label } } }
  } catch (error) {
    return mapLarkActionError(error, { verb: 'post', label, isWrite: true })
  }
}
