// Post handler and outbound delivery for Feishu / Lark local chat actions.
import type {
  ConnectorActionArgs,
  ConnectorActionResponse
} from '#shared/connector-action-contract'
import type { LocalActionContext } from '../local-connectors/chat-actions'
import { noteConnectorPost } from '../external-conversations/connector-post-note'
import { replyPreferringThread } from './lark-bridge-delivery'
import { prepareAnswerDelivery } from './lark-cards'
import type { LarkMessageResult, LarkRestClient } from './lark-rest-client'
import { recordLarkSentReply } from './lark-topic-history'
import { abortedLarkAction, resolveBotLarkClient, type LarkActionHost } from './lark-action-context'
import {
  formatLarkMessageRef,
  isLarkGroupSettingsRefusal,
  larkActionUuid,
  mapLarkActionError,
  stripNothingSent,
  type ParsedLarkRef
} from './lark-action-refs'
import { larkConversationExternalId } from './lark-message-text'
import { larkChatIsGroup } from './lark-chat-members'
import { larkMentionText } from './lark-mentions'
import { checkNotLarkWaking } from './lark-action-waking-guard'

export { checkNotLarkWaking }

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

export class LarkActionAbortedError extends Error {}

export async function sendLarkToDestination(
  host: LarkActionHost,
  client: LarkRestClient,
  target: ResolvedLarkDeliveryTarget,
  msgType: 'interactive' | 'file' | 'image',
  content: Record<string, unknown>,
  uuid: string | undefined,
  signal?: AbortSignal,
  everyone?: boolean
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
    (replyInThread) => {
      if (!replyInThread && signal?.aborted) {
        throw new LarkActionAbortedError()
      }
      return client.replyMessage({
        messageId: target.replyId,
        msgType,
        content,
        replyInThread,
        uuid
      })
    },
    host.bridge?.replyInThreadDisabled,
    target.appId,
    target.chatId,
    everyone ? isLarkGroupSettingsRefusal : undefined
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

export async function noteLarkPost(
  { stateStore }: LarkActionHost,
  { appId }: ParsedLarkRef,
  target: ResolvedLarkDeliveryTarget,
  { threadId, chatId, messageId }: LarkMessageResult,
  text: string,
  { bot, sessionId: from }: LocalActionContext
): Promise<void> {
  // Where the group refuses topics, a reply carries no thread of its own.
  const rootMessageId = target.kind === 'reply' ? target.replyId : undefined
  const containerId =
    threadId ??
    (rootMessageId && stateStore.findThread(appId, { rootMessageId })?.threadId) ??
    chatId
  if (containerId && messageId) {
    await noteConnectorPost(
      { source: 'lark', externalId: larkConversationExternalId(appId, containerId) },
      { id: messageId, botId: bot.id, text, at: Date.now(), from }
    )
  }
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
  const { everyone } = args
  let writeAttempted = false
  let fileAlreadySent = false
  try {
    const target = await resolveLarkDeliveryTarget(host, client, dest)
    if ('ok' in target) {
      return target
    }
    if (everyone && (target.kind === 'user' || !(await larkChatIsGroup(client, target.chatId)))) {
      return {
        ok: false,
        refusal: 'invalid_args',
        message: '--everyone works only in a Feishu / Lark group. Nothing sent.'
      }
    }
    const words = await larkMentionText(client, target, rawText, {
      strictMembers: true,
      ...(host.mentionRetry ? { memberLookup: host.mentionRetry } : {})
    })
    const unavailableMentions = words.mentions.degraded.reasons.filter(
      (mention) => mention.reason === 'members_unavailable'
    )
    if (unavailableMentions.length > 0) {
      const ids = [...new Set(unavailableMentions.map((mention) => mention.id))].join(', ')
      const failure = {
        ok: false as const,
        refusal: 'members_unavailable',
        message: `Feishu / Lark couldn't load the chat's member list after retries, so these mentions couldn't be rendered: ${ids}. Nothing sent.`,
        // `orca lark post --json` puts failure data under `error.data`.
        data: { mentions: words.mentions }
      }
      return failure
    }
    const text = everyone
      ? {
          ...words,
          markdown: `<at id=all></at>\n\n${words.markdown}`,
          plain: `@All ${words.plain}`
        }
      : words
    const delivery = await prepareAnswerDelivery(text)
    if (everyone && delivery.mode === 'file_upload') {
      return {
        ok: false,
        refusal: 'too_large',
        message:
          'A post with --everyone has to fit in one Feishu / Lark message. Shorten it, or post the rest separately. Nothing sent.'
      }
    }
    const aborted = abortedLarkAction(context.signal)
    if (aborted) {
      return aborted
    }
    if (delivery.mode === 'card') {
      writeAttempted = true
      const sent = await sendLarkToDestination(
        host,
        client,
        target,
        'interactive',
        delivery.card,
        larkActionUuid(args.postId),
        context.signal,
        everyone
      )
      recordLarkSentReply(sent.messageId, text.plain)
      await noteLarkPost(host, dest, target, sent, text.plain, context)
      return {
        ok: true,
        result: { target: { ref: larkPostedRef(dest, sent), label }, mentions: text.mentions }
      }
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
    const textFile = await sendLarkToDestination(
      host,
      client,
      target,
      'file',
      { file_key: uploaded.fileKey },
      larkActionUuid(args.postId, 'f'),
      context.signal
    )
    fileAlreadySent = true
    await noteLarkPost(host, dest, target, textFile, text.plain, context)
    if (context.signal?.aborted) {
      throw new LarkActionAbortedError()
    }
    const cardSent = await sendLarkToDestination(
      host,
      client,
      target,
      'interactive',
      delivery.summaryCard,
      larkActionUuid(args.postId, 'c'),
      context.signal
    )
    recordLarkSentReply(cardSent.messageId, text.plain)
    return {
      ok: true,
      result: { target: { ref: larkPostedRef(dest, cardSent), label }, mentions: text.mentions }
    }
  } catch (error) {
    const mapped =
      error instanceof LarkActionAbortedError
        ? (abortedLarkAction(context.signal) ?? {
            ok: false as const,
            refusal: 'request_aborted',
            message: 'Request cancelled. Nothing sent.'
          })
        : mapLarkActionError(error, { verb: 'post', label, isWrite: writeAttempted, everyone })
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
