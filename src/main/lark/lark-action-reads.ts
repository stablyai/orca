// Read & check handlers for Feishu / Lark local chat actions.
import type {
  ConnectorActionArgs,
  ConnectorActionResponse
} from '../../shared/connector-action-contract'
import type { LocalActionContext } from '../local-connectors/chat-actions'
import { getLarkMessage, resolveBotLarkClient, type LarkActionHost } from './lark-action-context'
import {
  formatLarkChatRef,
  formatLarkListedMessage,
  formatLarkMessageRef,
  mapLarkActionError,
  type ParsedLarkRef
} from './lark-action-refs'

const MAX_LARK_READ_LIMIT = 50
const DEFAULT_LARK_READ_LIMIT = 20

export async function handleLarkCheck(
  host: LarkActionHost,
  dest: ParsedLarkRef,
  args: ConnectorActionArgs,
  context: LocalActionContext
): Promise<ConnectorActionResponse> {
  if (args.join) {
    return {
      ok: false,
      refusal: 'unsupported',
      message:
        'Feishu / Lark bots cannot self-join groups; ask someone to add the bot to the group.'
    }
  }
  if (dest.kind !== 'chat') {
    return {
      ok: false,
      refusal: 'invalid_args',
      message: 'Pass a Feishu / Lark group chat ref to check.'
    }
  }
  const resolved = resolveBotLarkClient(host, context.bot, dest.appId)
  if ('error' in resolved) {
    return { ok: false, refusal: 'not_connected', message: resolved.error }
  }
  const states = await host.listAppStates(context.bot.id).catch(() => [])
  const state = states.find((s) => s.appId === dest.appId)
  const canRead = state?.groupMsgStatus === 'active'
  try {
    const chat = await resolved.client.getChat(dest.chatId)
    return {
      ok: true,
      result: {
        target: {
          ref: formatLarkChatRef(dest.appId, dest.chatId),
          label: chat?.name ?? dest.chatId
        },
        access: {
          member: true,
          canRead,
          canPost: true,
          ...(!canRead
            ? {
                howToJoin:
                  'Group history requires admin approval for im:message.group_msg in Feishu / Lark settings.'
              }
            : {})
        }
      }
    }
  } catch (error) {
    const mapped = mapLarkActionError(error, { verb: 'check' })
    if (mapped.refusal === 'not_in_place') {
      return {
        ok: true,
        result: {
          target: { ref: formatLarkChatRef(dest.appId, dest.chatId), label: dest.chatId },
          access: {
            member: false,
            canRead: false,
            canPost: false,
            howToJoin: 'Feishu / Lark bots cannot self-join groups; ask someone to add this bot.'
          }
        }
      }
    }
    return mapped
  }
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
  const resolved = resolveBotLarkClient(host, context.bot, dest.appId)
  if ('error' in resolved) {
    return { ok: false, refusal: 'not_connected', message: resolved.error }
  }
  const { client } = resolved
  const states = await host.listAppStates(context.bot.id).catch(() => [])
  const botOpenId = states.find((s) => s.appId === dest.appId)?.botOpenId
  let resolvedThreadId =
    dest.kind === 'thread' ? dest.threadId : dest.kind === 'message' ? dest.threadId : undefined
  if (dest.kind === 'message' && !resolvedThreadId) {
    const fetched = await getLarkMessage(client, dest.messageId).catch(() => null)
    if (fetched?.threadId) {
      resolvedThreadId = fetched.threadId
    }
  }
  const containerIdType: 'chat' | 'thread' = resolvedThreadId ? 'thread' : 'chat'
  const containerId = resolvedThreadId ?? dest.chatId
  const pageSize = Math.min(MAX_LARK_READ_LIMIT, Math.max(1, args.limit ?? DEFAULT_LARK_READ_LIMIT))
  try {
    const page = await client.listMessages({
      containerId,
      containerIdType,
      sortType: 'ByCreateTimeDesc',
      pageSize,
      ...(args.before ? { pageToken: args.before } : {})
    })
    const seen = new Map(host.stateStore.listSeenPeople(dest.appId).map((p) => [p.openId, p.name]))
    const messages = page.items.toReversed().map((msg) => {
      const chatId = msg.chatId ?? dest.chatId
      const threadId = msg.threadId ?? resolvedThreadId
      const isApp = msg.senderType === 'app'
      const author = isApp
        ? resolved.app.botName || 'App'
        : (msg.senderId && seen.get(msg.senderId)) || msg.senderId || 'someone'
      const at = Number(msg.createTime)
      return {
        ref: formatLarkMessageRef(dest.appId, chatId, msg.messageId, threadId),
        label: msg.messageId,
        author,
        ...(isApp ? { app: true as const } : {}),
        text: formatLarkListedMessage(msg, botOpenId),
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
