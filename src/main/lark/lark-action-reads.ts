// Read handler for Feishu / Lark local chat actions.
import type {
  ConnectorActionArgs,
  ConnectorActionResponse
} from '#shared/connector-action-contract'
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
  formatLarkThreadRef,
  mapLarkActionError,
  type ParsedLarkRef
} from './lark-action-refs'
import { canIncludeLarkMessageAttachments, listLarkMessageAttachments } from './lark-attachments'
import { extractLarkCardText, formatLarkListedMessage } from './lark-message-text'
import { addLarkCardNames, withOriginalLarkCards } from './lark-original-cards'
import { larkReadRefusal } from './lark-read-access'
import type { LarkListedMessage } from './lark-rest-client'
import { lookupLarkSentReply } from './lark-topic-history'

const MAX_LARK_READ_LIMIT = 50
const DEFAULT_LARK_READ_LIMIT = 20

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
      const readRefusal = (message: LarkListedMessage) =>
        larkReadRefusal(
          host,
          client,
          { ...dest, kind: 'message', messageId: message.messageId, threadId: message.threadId },
          context,
          message
        )
      return await handleLarkReadDownload(
        client,
        ownerOpenId,
        dest,
        label,
        args.download,
        context,
        readRefusal
      )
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
    const page = await client.listMessages(listQuery)
    const { appId } = dest
    const readIn =
      page.items[0]?.chatId ??
      host.stateStore.findThread(appId, { threadId: resolvedThreadId })?.chatId ??
      ''
    const refusal = await larkReadRefusal(
      host,
      client,
      resolvedThreadId
        ? { kind: 'thread', appId, chatId: readIn, threadId: resolvedThreadId }
        : { kind: 'chat', appId, chatId: dest.chatId },
      context
    )
    if (refusal) {
      return refusal
    }
    const seen = new Map(host.stateStore.listSeenPeople(dest.appId).map((p) => [p.openId, p.name]))
    if (botOpenId && resolved.app.botName) {
      seen.set(botOpenId, resolved.app.botName)
    }
    if (resolved.app.ownerOpenId && resolved.app.ownerName && !seen.get(resolved.app.ownerOpenId)) {
      seen.set(resolved.app.ownerOpenId, resolved.app.ownerName)
    }
    const ordered = await withOriginalLarkCards(
      page.items.toReversed(),
      async (request) => (await client.listMessages({ ...listQuery, ...request })).items
    )
    await addLarkCardNames(seen, ordered, client, ordered[0]?.chatId ?? dest.chatId)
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
      // Prefer full API card bodies over the 2,000-char clipped history cache; only fall back when API yields [card].
      const localCardText =
        isSelf &&
        msg.msgType === 'interactive' &&
        !msg.deleted &&
        extractLarkCardText(msg.bodyContent) === '[card]'
          ? lookupLarkSentReply(msg.messageId)
          : undefined
      const rawFiles = listLarkMessageAttachments(msg.msgType, msg.bodyContent ?? '').filter(
        (entry) => entry.kind !== 'unsupported' && entry.key
      )
      const files =
        rawFiles.length > 0 &&
        canIncludeLarkMessageAttachments(msg, {
          bot: context.bot,
          appId: dest.appId,
          ownerOpenId,
          chatId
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
          formatLarkListedMessage(msg, {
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
        target: {
          ref: resolvedThreadId
            ? formatLarkThreadRef(dest.appId, dest.chatId, resolvedThreadId)
            : formatLarkChatRef(dest.appId, dest.chatId),
          label
        },
        messages,
        ...(page.hasMore && page.pageToken ? { before: page.pageToken } : {})
      }
    }
  } catch (error) {
    return mapLarkActionError(error, { verb: 'read', label })
  }
}
