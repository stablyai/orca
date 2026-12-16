// Local Feishu / Lark Open API operations backing `orca lark chats|read|post|react`.
import type {
  LarkCliChatsResult,
  LarkCliMessage,
  LarkCliPostResult,
  LarkCliReadResult,
  LarkCliReactResult,
  LarkPostFormat
} from '../../shared/rpc-contract/connectors/lark-cli-params'
import { prepareAnswerDelivery } from './lark-cards'
import { extractReadableLarkMessage, formatLarkCliApiError } from './lark-cli-text'
import { asLarkRecord, asLarkString, LarkApiError } from './lark-http-transport'
import type { LarkMessageResult, LarkRestClient } from './lark-rest-client'
import type { LarkStateStore } from './lark-state-store'

export type LarkCliActionContext = {
  client: LarkRestClient
  stateStore: LarkStateStore
  appId: string
  botName: string
  botOpenId?: string
}

const DEFAULT_CHATS_LIMIT = 50
const DEFAULT_READ_LIMIT = 20

export async function listLarkCliChats(
  ctx: LarkCliActionContext,
  limit = DEFAULT_CHATS_LIMIT
): Promise<LarkCliChatsResult> {
  try {
    const page = await ctx.client.listChats({ pageSize: limit })
    return {
      appId: ctx.appId,
      chats: page.items.map((chat) => ({ chatId: chat.chatId, name: chat.name })),
      hasMore: page.hasMore
    }
  } catch (error) {
    throw formatLarkCliApiError(error)
  }
}

export async function readLarkCliMessages(
  ctx: LarkCliActionContext,
  target: string,
  limit = DEFAULT_READ_LIMIT
): Promise<LarkCliReadResult> {
  const containerType = target.startsWith('omt_') ? 'thread' : 'chat'
  try {
    const page = await ctx.client.listMessages({
      containerId: target,
      containerIdType: containerType,
      sortType: 'ByCreateTimeDesc',
      pageSize: limit
    })
    const peopleByOpenId = new Map(
      ctx.stateStore
        .listSeenPeople(ctx.appId)
        .filter((person) => person.name.trim().length > 0)
        .map((person) => [person.openId, person.name] as const)
    )
    const messages: LarkCliMessage[] = page.items.toReversed().map((msg) => {
      const senderName = msg.senderId ? peopleByOpenId.get(msg.senderId) : undefined
      return {
        messageId: msg.messageId,
        ...(msg.threadId ? { threadId: msg.threadId } : {}),
        ...(msg.rootId ? { rootId: msg.rootId } : {}),
        ...(msg.parentId ? { parentId: msg.parentId } : {}),
        ...(msg.chatId ? { chatId: msg.chatId } : {}),
        msgType: msg.msgType,
        ...(msg.createTime ? { createTime: msg.createTime } : {}),
        ...(msg.senderId ? { senderId: msg.senderId } : {}),
        ...(senderName ? { senderName } : {}),
        ...(msg.senderType ? { senderType: msg.senderType } : {}),
        text: extractReadableLarkMessage(msg, ctx.botOpenId)
      }
    })
    return { appId: ctx.appId, target, containerType, messages, hasMore: page.hasMore }
  } catch (error) {
    throw formatLarkCliApiError(error)
  }
}

async function resolveThreadRootMessageId(
  ctx: LarkCliActionContext,
  threadId: string
): Promise<string | null> {
  const known = ctx.stateStore.findThread(ctx.appId, { threadId })
  if (known?.rootMessageId) {
    return known.rootMessageId
  }
  const page = await ctx.client.listMessages({
    containerId: threadId,
    containerIdType: 'thread',
    sortType: 'ByCreateTimeAsc',
    pageSize: 1
  })
  return page.items[0]?.messageId ?? null
}

export type LarkMessageLocation = {
  chatId?: string
  threadId?: string
  rootId?: string
}

/** Looks up the chat/thread a message belongs to via GET /open-apis/im/v1/messages/:message_id. */
export async function fetchLarkMessageLocation(
  client: LarkRestClient,
  messageId: string
): Promise<LarkMessageLocation | null> {
  try {
    const raw = await client.authedGet(`/open-apis/im/v1/messages/${encodeURIComponent(messageId)}`)
    const data = asLarkRecord(raw.data)
    const items = Array.isArray(data?.items) ? data.items : []
    const item = asLarkRecord(items[0])
    if (!item) {
      return null
    }
    return {
      chatId: asLarkString(item.chat_id),
      threadId: asLarkString(item.thread_id),
      rootId: asLarkString(item.root_id)
    }
  } catch (error) {
    throw formatLarkCliApiError(error)
  }
}

type PostDestination =
  | { kind: 'chat'; chatId: string }
  | { kind: 'reply'; messageId: string; inThread: boolean }

async function sendPayload(
  client: LarkRestClient,
  target: PostDestination,
  msgType: 'interactive' | 'text' | 'file',
  content: string | Record<string, unknown>,
  uuid?: string
): Promise<LarkMessageResult> {
  if (target.kind === 'chat') {
    return client.sendMessage({
      receiveIdType: 'chat_id',
      receiveId: target.chatId,
      msgType,
      content,
      uuid
    })
  }
  return client.replyMessage({
    messageId: target.messageId,
    msgType,
    content,
    replyInThread: target.inThread,
    uuid
  })
}

export async function postLarkCliMessage(
  ctx: LarkCliActionContext,
  input: {
    target: string
    text: string
    inThread?: boolean
    format?: LarkPostFormat
    postId?: string
  }
): Promise<LarkCliPostResult> {
  const format: LarkPostFormat = input.format ?? 'card'
  try {
    let destination: PostDestination
    if (input.target.startsWith('oc_')) {
      destination = { kind: 'chat', chatId: input.target }
    } else if (input.target.startsWith('om_')) {
      destination = { kind: 'reply', messageId: input.target, inThread: input.inThread === true }
    } else {
      const rootMessageId = await resolveThreadRootMessageId(ctx, input.target)
      if (!rootMessageId) {
        throw new Error(
          `Could not resolve a message for thread ${input.target}; pass a message id (om_...) instead.`
        )
      }
      destination = { kind: 'reply', messageId: rootMessageId, inThread: true }
    }

    let sent: LarkMessageResult
    if (format === 'text') {
      sent = await sendPayload(
        ctx.client,
        destination,
        'text',
        JSON.stringify({ text: input.text }),
        input.postId
      )
    } else {
      const delivery = prepareAnswerDelivery({ markdown: input.text, footerText: ctx.botName })
      if (delivery.mode === 'card') {
        sent = await sendPayload(
          ctx.client,
          destination,
          'interactive',
          delivery.card,
          input.postId
        )
      } else {
        const uploaded = await ctx.client.uploadFile({
          fileName: delivery.fileName,
          fileType: 'stream',
          bytes: delivery.fileBytes
        })
        if (!uploaded.fileKey) {
          throw new Error('Feishu / Lark file upload returned no file key.')
        }
        sent = await sendPayload(
          ctx.client,
          destination,
          'interactive',
          delivery.summaryCard,
          input.postId ? `${input.postId}:card` : undefined
        )
        try {
          await sendPayload(
            ctx.client,
            destination,
            'file',
            { file_key: uploaded.fileKey },
            input.postId ? `${input.postId}:file` : undefined
          )
        } catch (fileError) {
          const formatted = formatLarkCliApiError(fileError)
          if (sent.messageId) {
            try {
              await ctx.client.deleteMessage(sent.messageId)
            } catch {
              throw new Error(
                `Summary card ${sent.messageId} was posted, but attaching reply.md failed (${formatted.message}). Check the chat before retrying.`
              )
            }
          }
          throw formatted
        }
      }
    }

    return {
      appId: ctx.appId,
      messageId: sent.messageId,
      ...(sent.chatId ? { chatId: sent.chatId } : {}),
      ...(sent.threadId ? { threadId: sent.threadId } : {}),
      ...(sent.rootId ? { rootId: sent.rootId } : {}),
      format
    }
  } catch (error) {
    if (error instanceof LarkApiError) {
      throw formatLarkCliApiError(error)
    }
    throw error
  }
}

export async function reactLarkCliMessage(
  ctx: LarkCliActionContext,
  messageId: string,
  emoji: string
): Promise<LarkCliReactResult> {
  try {
    const result = await ctx.client.addReaction(messageId, emoji)
    return { appId: ctx.appId, messageId, emoji, reactionId: result.reactionId }
  } catch (error) {
    throw formatLarkCliApiError(error)
  }
}
