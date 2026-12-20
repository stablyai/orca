// Post handler, waking-conversation guard, and outbound delivery for Feishu / Lark local chat actions.
import { botLarkApps } from '../../shared/bot-types'
import type {
  ConnectorActionArgs,
  ConnectorActionResponse
} from '../../shared/connector-action-contract'
import { USE_REPLY_REFUSAL, type LocalActionContext } from '../local-connectors/chat-actions'
import { replyPreferringThread } from './lark-bridge-delivery'
import { prepareAnswerDelivery } from './lark-cards'
import { parseLarkConversationExternalId, parseLarkOwnerOpenIdContainer } from './lark-message-text'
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
  stripNothingSent,
  type ParsedLarkRef
} from './lark-action-refs'

const WAKING_VERIFY_REFUSAL =
  "Couldn't verify whether that Feishu / Lark destination is the conversation that woke you. Nothing sent."

/** Refuses posting/attaching into the waking Feishu conversation (DM, group thread, or same-tenant second app); fails closed on lookup errors. */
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
  if (!parsed) {
    return null
  }
  const sameApp = parsed.appId === dest.appId
  const apps = botLarkApps(context.bot)
  const wakingApp = apps.find((a) => a.appId === parsed.appId)
  const destApp = apps.find((a) => a.appId === dest.appId)
  const sameTenant = Boolean(
    wakingApp &&
    destApp &&
    wakingApp.region === destApp.region &&
    (!wakingApp.tenantName || !destApp.tenantName || wakingApp.tenantName === destApp.tenantName)
  )
  // User open_ids are app-scoped; group chat/thread/message ids are tenant-scoped.
  if (!sameApp && (dest.kind === 'user' || !sameTenant)) {
    return null
  }
  if (matchesParsedWaking(dest, parsed.containerId, host.stateStore, parsed.appId)) {
    return { ok: false, refusal: 'use_reply', message: USE_REPLY_REFUSAL }
  }
  const wakingThread = host.stateStore.findThread(parsed.appId, { threadId: parsed.containerId })
  const wakingIsThread = Boolean(wakingThread) || parsed.containerId.startsWith('omt_')
  // Waking 1:1 DM (non-thread chat_id): a user ref to the DM partner must be refused as use_reply.
  if (
    dest.kind === 'user' &&
    !wakingIsThread &&
    !parseLarkOwnerOpenIdContainer(parsed.containerId)
  ) {
    const wakingClient = host.getRestClient(parsed.appId) ?? client
    try {
      const members = await wakingClient.listChatMembers(parsed.containerId, { pageSize: 5 })
      if (
        !members.hasMore &&
        members.items.length === 1 &&
        members.items[0]!.openId === dest.openId
      ) {
        return { ok: false, refusal: 'use_reply', message: USE_REPLY_REFUSAL }
      }
    } catch {
      return { ok: false, refusal: 'refused', message: WAKING_VERIFY_REFUSAL }
    }
    return null
  }
  if (dest.kind === 'message') {
    const wakingChatId = wakingThread?.chatId ?? (!wakingIsThread ? parsed.containerId : undefined)
    const couldOverlap = !wakingChatId || !dest.chatId || dest.chatId === wakingChatId
    if (!couldOverlap) {
      return null
    }
    let msg: Awaited<ReturnType<typeof getLarkMessage>>
    try {
      msg = await getLarkMessage(client, dest.messageId)
    } catch {
      return { ok: false, refusal: 'refused', message: WAKING_VERIFY_REFUSAL }
    }
    if (!msg) {
      return { ok: false, refusal: 'refused', message: WAKING_VERIFY_REFUSAL }
    }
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
    return replyPreferringThread(
      (replyInThread) =>
        client.replyMessage({
          messageId: dest.messageId,
          msgType,
          content,
          replyInThread,
          uuid
        }),
      host.bridge?.replyInThreadDisabled,
      dest.appId,
      dest.chatId
    )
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
    return replyPreferringThread(
      (replyInThread) =>
        client.replyMessage({
          messageId: rootId,
          msgType,
          content,
          replyInThread,
          uuid
        }),
      host.bridge?.replyInThreadDisabled,
      dest.appId,
      dest.chatId
    )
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
  let fileAlreadySent = false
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
    // Send the full file first so a summary card never goes out claiming an attachment that failed.
    const fileSent = await sendLarkToDestination(
      host,
      client,
      dest,
      'file',
      { file_key: uploaded.fileKey },
      larkActionUuid(args.postId, 'f')
    )
    if ('ok' in fileSent) {
      return fileSent
    }
    fileAlreadySent = true
    const cardSent = await sendLarkToDestination(
      host,
      client,
      dest,
      'interactive',
      delivery.summaryCard,
      larkActionUuid(args.postId, 'c')
    )
    if ('ok' in cardSent) {
      return {
        ...cardSent,
        message: `${stripNothingSent(cardSent.message)} The full reply file was already sent; do not resend it.`
      }
    }
    recordLarkSentReply(cardSent.messageId, text)
    return { ok: true, result: { target: { ref: larkPostedRef(dest, cardSent), label } } }
  } catch (error) {
    const mapped = mapLarkActionError(error, { verb: 'post', label, isWrite: true })
    if (!fileAlreadySent) {
      return mapped
    }
    const note =
      mapped.refusal === 'post_uncertain'
        ? 'The full reply file was already sent; check the chat before retrying the summary.'
        : 'The full reply file was already sent; do not resend it.'
    return { ...mapped, message: `${stripNothingSent(mapped.message)} ${note}` }
  }
}
