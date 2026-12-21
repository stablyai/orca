// Read handler for Feishu / Lark local chat actions.
import type {
  ConnectorActionArgs,
  ConnectorActionResponse
} from '../../shared/connector-action-contract'
import type { LocalActionContext } from '../local-connectors/chat-actions'
import {
  getLarkMessage,
  isOwnLarkMessage,
  resolveBotLarkClient,
  type LarkActionHost
} from './lark-action-context'
import { handleLarkReadDownload } from './lark-action-read-download'
import {
  formatLarkChatRef,
  formatLarkMessageRef,
  mapLarkActionError,
  type ParsedLarkRef
} from './lark-action-refs'
import { canIncludeLarkMessageAttachments, listLarkMessageAttachments } from './lark-attachments'
import { isLarkAuthError, isLarkPermissionPendingError, LarkApiError } from './lark-http-transport'
import { extractLarkCardText, formatLarkListedMessage } from './lark-message-text'
import { lookupLarkSentReply } from './lark-topic-history'

const MAX_LARK_READ_LIMIT = 50
const DEFAULT_LARK_READ_LIMIT = 20
const MAX_CARD_FALLBACK_LOOKUPS = 10
const NON_PARAM_LARK_CODES = new Set([230002, 230004, 230011, 230027])

function isCardContentTypeParamError(error: unknown): boolean {
  if (!(error instanceof LarkApiError)) {
    return false
  }
  if (
    isLarkAuthError(error) ||
    isLarkPermissionPendingError(error) ||
    (error.code !== null && NON_PARAM_LARK_CODES.has(error.code))
  ) {
    return false
  }
  return (
    error.apiMessage.toLowerCase().includes('card_msg_content_type') ||
    error.code === 99992402 ||
    error.code === 230001 ||
    error.httpStatus === 400
  )
}

export async function handleLarkRead(
  host: LarkActionHost,
  dest: ParsedLarkRef,
  label: string,
  args: ConnectorActionArgs,
  context: LocalActionContext
): Promise<ConnectorActionResponse> {
  if (dest.kind !== 'chat' && dest.kind !== 'thread' && dest.kind !== 'message') {
    return {
      ok: false,
      refusal: 'invalid_args',
      message: 'Pass a Feishu / Lark group chat or thread ref to read.'
    }
  }
  const resolved = await resolveBotLarkClient(host, context.bot, dest.appId)
  if ('error' in resolved) {
    return { ok: false, refusal: 'not_connected', message: resolved.error }
  }
  const { client, botOpenId } = resolved
  const { ownerOpenId } = resolved.app
  let resolvedThreadId =
    dest.kind === 'thread' ? dest.threadId : dest.kind === 'message' ? dest.threadId : undefined
  try {
    if (args.download) {
      return await handleLarkReadDownload(client, ownerOpenId, dest, label, args.download, context)
    }
    if (dest.kind === 'message' && !resolvedThreadId) {
      const fetched = await getLarkMessage(client, dest.messageId)
      if (!fetched) {
        return {
          ok: false,
          refusal: 'not_found',
          message: "Couldn't find that Feishu / Lark message."
        }
      }
      if (fetched.threadId) {
        resolvedThreadId = fetched.threadId
      }
    }
    const containerIdType: 'chat' | 'thread' = resolvedThreadId ? 'thread' : 'chat'
    const containerId = resolvedThreadId ?? dest.chatId
    const pageSize = Math.min(
      MAX_LARK_READ_LIMIT,
      Math.max(1, args.limit ?? DEFAULT_LARK_READ_LIMIT)
    )
    const listQuery = {
      containerId,
      containerIdType,
      sortType: 'ByCreateTimeDesc' as const,
      pageSize,
      ...(args.before ? { pageToken: args.before } : {})
    }
    let usedUserCardContent = true
    let page: Awaited<ReturnType<typeof client.listMessages>>
    try {
      page = await client.listMessages({ ...listQuery, cardMsgContentType: 'user_card_content' })
    } catch (error) {
      if (!isCardContentTypeParamError(error)) {
        throw error
      }
      usedUserCardContent = false
      page = await client.listMessages(listQuery)
    }
    const seen = new Map(host.stateStore.listSeenPeople(dest.appId).map((p) => [p.openId, p.name]))
    if (resolved.app.ownerOpenId && resolved.app.ownerName && !seen.get(resolved.app.ownerOpenId)) {
      seen.set(resolved.app.ownerOpenId, resolved.app.ownerName)
    }
    const ordered = page.items.toReversed()
    const fallbackIds = usedUserCardContent
      ? ordered
          .filter(
            (msg) =>
              msg.msgType === 'interactive' &&
              !msg.deleted &&
              !(
                msg.senderType === 'app' &&
                isOwnLarkMessage(msg, dest.appId, botOpenId) &&
                lookupLarkSentReply(msg.messageId)
              ) &&
              extractLarkCardText(msg.bodyContent) === '[card]'
          )
          .slice(0, MAX_CARD_FALLBACK_LOOKUPS)
          .map((msg) => msg.messageId)
      : []
    const downgradedById = new Map<string, string>()
    if (fallbackIds.length > 0) {
      const fetched = await Promise.all(
        fallbackIds.map(async (id) => ({
          id,
          msg: await getLarkMessage(client, id).catch(() => null)
        }))
      )
      for (const { id, msg } of fetched) {
        if (msg?.bodyContent) {
          downgradedById.set(id, msg.bodyContent)
        }
      }
    }
    const messages = ordered.map((msg) => {
      const chatId = msg.chatId ?? dest.chatId
      const threadId = msg.threadId ?? resolvedThreadId
      const isApp = msg.senderType === 'app'
      const isSelf = isApp && isOwnLarkMessage(msg, dest.appId, botOpenId)
      const author = isSelf
        ? resolved.app.botName || 'App'
        : isApp
          ? msg.senderId || 'App'
          : (msg.senderId && seen.get(msg.senderId)) || msg.senderId || 'someone'
      const at = Number(msg.createTime)
      const effectiveMsg = downgradedById.has(msg.messageId)
        ? { ...msg, bodyContent: downgradedById.get(msg.messageId) }
        : msg
      // Prefer full API card bodies over the 2,000-char clipped history cache; only fall back when API yields [card].
      const localCardText =
        isSelf &&
        effectiveMsg.msgType === 'interactive' &&
        !effectiveMsg.deleted &&
        extractLarkCardText(effectiveMsg.bodyContent) === '[card]'
          ? lookupLarkSentReply(msg.messageId)
          : undefined
      const rawFiles = listLarkMessageAttachments(
        effectiveMsg.msgType,
        effectiveMsg.bodyContent ?? ''
      ).filter((entry) => entry.kind !== 'unsupported' && entry.key)
      const files =
        rawFiles.length > 0 &&
        canIncludeLarkMessageAttachments(effectiveMsg, {
          bot: context.bot,
          appId: dest.appId,
          ownerOpenId,
          chatId,
          isGroup: true
        })
          ? rawFiles.map((entry) => ({
              id: entry.key,
              name: entry.name,
              ...(entry.mimeType ? { type: entry.mimeType } : {})
            }))
          : []
      return {
        ref: formatLarkMessageRef(dest.appId, chatId, msg.messageId, threadId),
        label: msg.messageId,
        author,
        ...(isApp ? { app: true as const } : {}),
        text:
          formatLarkListedMessage(effectiveMsg, {
            botOpenId,
            localCardText,
            mentionNames: seen,
            placeholder: true
          }) ?? `[${msg.msgType}]`,
        ...(files.length > 0 ? { files } : {}),
        at: Number.isFinite(at) ? at : 0
      }
    })
    return {
      ok: true,
      result: {
        target: { ref: formatLarkChatRef(dest.appId, dest.chatId), label },
        messages,
        ...(page.hasMore && page.pageToken ? { before: page.pageToken } : {})
      }
    }
  } catch (error) {
    return mapLarkActionError(error, { verb: 'read', label })
  }
}
