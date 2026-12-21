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
  abortedLarkAction,
  getLarkMessage,
  matchesParsedWaking,
  resolveBotLarkClient,
  type LarkActionHost
} from './lark-action-context'
import {
  formatLarkMessageRef,
  larkActionUuid,
  mapLarkActionError,
  normalizeLarkCardMentions,
  stripNothingSent,
  type ParsedLarkRef
} from './lark-action-refs'

const WAKING_VERIFY_REFUSAL =
  "Couldn't verify whether that Feishu / Lark destination is the conversation that woke you. Nothing sent."

/** Refuses posting/attaching into the waking Feishu conversation (DM, group thread, or same-tenant second app); fails closed on unknown DM or lookup failure. */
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
  // Waking 1:1 DM (non-thread chat_id): compare against the DM sender open_id recorded by LarkRouter; fail closed if unknown.
  if (
    dest.kind === 'user' &&
    !wakingIsThread &&
    !parseLarkOwnerOpenIdContainer(parsed.containerId)
  ) {
    const dmPeer = host.stateStore
      .listSeenPeople(parsed.appId)
      .find((p) => p.dmChatId === parsed.containerId)
    if (!dmPeer) {
      return { ok: false, refusal: 'refused', message: WAKING_VERIFY_REFUSAL }
    }
    return dmPeer.openId === dest.openId
      ? { ok: false, refusal: 'use_reply', message: USE_REPLY_REFUSAL }
      : null
  }
  if (dest.kind === 'message') {
    // Always verify the message's actual chat/thread from Lark; caller-supplied dest.chatId is untrusted.
    const msg = await getLarkMessage(client, dest.messageId).catch(() => null)
    if (!msg) {
      return { ok: false, refusal: 'refused', message: WAKING_VERIFY_REFUSAL }
    }
    if (matchesParsedWaking(dest, parsed.containerId, host.stateStore, parsed.appId, msg)) {
      return { ok: false, refusal: 'use_reply', message: USE_REPLY_REFUSAL }
    }
  }
  return null
}

export type ResolvedLarkDeliveryTarget =
  | { kind: 'chat'; chatId: string }
  | { kind: 'user'; openId: string }
  | { kind: 'reply'; replyId: string; appId: string; chatId: string }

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

/** Validates destination kind and resolves any thread root before file preparation or uploads. */
export async function resolveLarkDeliveryTarget(
  host: LarkActionHost,
  client: LarkRestClient,
  dest: ParsedLarkRef
): Promise<ResolvedLarkDeliveryTarget | Extract<ConnectorActionResponse, { ok: false }>> {
  if (dest.kind === 'chat') {
    return { kind: 'chat', chatId: dest.chatId }
  }
  if (dest.kind === 'user') {
    return { kind: 'user', openId: dest.openId }
  }
  if (dest.kind === 'message') {
    return { kind: 'reply', replyId: dest.messageId, appId: dest.appId, chatId: dest.chatId }
  }
  if (dest.kind === 'thread') {
    const replyId = await resolveThreadRootId(host, client, dest.appId, dest.threadId)
    if (!replyId) {
      return {
        ok: false,
        refusal: 'not_found',
        message: "Couldn't find the root message of that Feishu / Lark thread. Nothing sent."
      }
    }
    return { kind: 'reply', replyId, appId: dest.appId, chatId: dest.chatId }
  }
  return {
    ok: false,
    refusal: 'invalid_args',
    message: 'Pass a Feishu / Lark chat, thread, message, or person ref. Nothing sent.'
  }
}

export async function sendLarkToDestination(
  host: LarkActionHost,
  client: LarkRestClient,
  target: ResolvedLarkDeliveryTarget,
  msgType: 'interactive' | 'file' | 'image',
  content: Record<string, unknown>,
  uuid: string | undefined
): Promise<LarkMessageResult> {
  if (target.kind === 'chat' || target.kind === 'user') {
    return client.sendMessage({
      receiveIdType: target.kind === 'chat' ? 'chat_id' : 'open_id',
      receiveId: target.kind === 'chat' ? target.chatId : target.openId,
      msgType,
      content,
      uuid
    })
  }
  return replyPreferringThread(
    (replyInThread) =>
      client.replyMessage({
        messageId: target.replyId,
        msgType,
        content,
        replyInThread,
        uuid
      }),
    host.bridge?.replyInThreadDisabled,
    target.appId,
    target.chatId
  )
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
  const resolved = await resolveBotLarkClient(host, context.bot, dest.appId)
  if ('error' in resolved) {
    return { ok: false, refusal: 'not_connected', message: resolved.error }
  }
  const { client } = resolved
  const wakingRefusal = await checkNotLarkWaking(host, client, dest, context)
  if (wakingRefusal) {
    return wakingRefusal
  }
  const rawText = args.text?.trim()
  if (!rawText) {
    return {
      ok: false,
      refusal: 'invalid_args',
      message: 'Pass message text to post. Nothing sent.'
    }
  }
  const text = normalizeLarkCardMentions(rawText)
  let writeAttempted = false
  let fileAlreadySent = false
  try {
    const target = await resolveLarkDeliveryTarget(host, client, dest)
    if ('ok' in target) {
      return target
    }
    const aborted = abortedLarkAction(context.signal)
    if (aborted) {
      return aborted
    }
    const delivery = prepareAnswerDelivery({ markdown: text })
    if (delivery.mode === 'card') {
      writeAttempted = true
      const sent = await sendLarkToDestination(
        host,
        client,
        target,
        'interactive',
        delivery.card,
        larkActionUuid(args.postId)
      )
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
    const abortedBeforeSend = abortedLarkAction(context.signal)
    if (abortedBeforeSend) {
      return abortedBeforeSend
    }
    // Send the full file first so a summary card never goes out claiming an attachment that failed.
    writeAttempted = true
    await sendLarkToDestination(
      host,
      client,
      target,
      'file',
      { file_key: uploaded.fileKey },
      larkActionUuid(args.postId, 'f')
    )
    fileAlreadySent = true
    const cardSent = await sendLarkToDestination(
      host,
      client,
      target,
      'interactive',
      delivery.summaryCard,
      larkActionUuid(args.postId, 'c')
    )
    recordLarkSentReply(cardSent.messageId, text)
    return { ok: true, result: { target: { ref: larkPostedRef(dest, cardSent), label } } }
  } catch (error) {
    const mapped = mapLarkActionError(error, { verb: 'post', label, isWrite: writeAttempted })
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
