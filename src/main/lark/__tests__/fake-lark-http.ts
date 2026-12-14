// HTTP Open API routes for FakeLarkServer (auth, bot info, messages, reactions, files, chats).
import type { IncomingMessage, ServerResponse } from 'node:http'

export type FakeLarkAppConfig = {
  appId: string
  appSecret: string
  botOpenId: string
  botName: string
  activateStatus?: number
  groupMsgMissing?: boolean
  replyInThreadUnsupported?: boolean
  recalledMessageIds?: string[]
  /** Chat ids the bot cannot post to, and the Lark code each answers (230034 invalid receive_id,
   *  230002 bot not in the chat, 230001 generic parameter error, …). */
  chatSendCodes?: Record<string, number>
  reactionError?: { httpStatus: number; code: number; msg: string }
  chats?: { chatId: string; name: string; members: { openId: string; name: string }[] }[]
}

/** Subset of official Lark emoji_type keys from /server-docs/im-v1/message-reaction/emojis-introduce. */
const VALID_LARK_EMOJI_TYPES = new Set([
  'OK',
  'THUMBSUP',
  'DONE',
  'SMILE',
  'THINKING',
  'GLANCE',
  'Typing',
  'Get',
  'OnIt',
  'CheckMark',
  'HEART'
])

export type RecordedMessageOp = {
  kind: 'send' | 'reply' | 'patch' | 'delete'
  messageId: string
  targetId?: string
  /** A send's receive_id_type (open_id addresses the p2p chat that id belongs to). */
  receiveIdType?: string
  msgType?: string
  content?: string
  replyInThread?: boolean
  uuid?: string
}

export type FakeLarkWsClientConfig = {
  PingInterval: number
  ReconnectCount: number
  ReconnectInterval: number
  ReconnectNonce: number
}

export type FakeLarkEndpointOverride =
  | { httpStatus: number; body?: unknown }
  | { code: number; msg?: string }

export type FakeLarkHttpState = {
  baseUrl: string
  port: number
  apps: Map<string, FakeLarkAppConfig>
  tokens: Map<string, string>
  ops: RecordedMessageOp[]
  reactions: { messageId: string; emojiType: string }[]
  uploads: { fileName: string; fileKey: string }[]
  nextMessageId: (prefix: string) => string
  wsClientConfig: FakeLarkWsClientConfig
  endpointOverrides: FakeLarkEndpointOverride[]
  endpointCalls: { appId: string; locale?: string }[]
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(payload))
}

export function readFakeRecord(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrowed to plain object.
      return parsed as Record<string, unknown>
    }
  } catch {}
  return {}
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)

export function handleFakeLarkHttp(
  state: FakeLarkHttpState,
  req: IncomingMessage,
  body: string,
  res: ServerResponse
): void {
  const url = new URL(req.url ?? '/', state.baseUrl)
  const path = url.pathname
  if (path === '/callback/ws/endpoint' && req.method === 'POST') {
    const data = readFakeRecord(body)
    const appId = str(data.AppID) ?? ''
    const localeHeader = req.headers.locale
    state.endpointCalls.push({
      appId,
      ...(typeof localeHeader === 'string' ? { locale: localeHeader } : {})
    })
    const override = state.endpointOverrides.shift()
    if (override) {
      if ('httpStatus' in override) {
        sendJson(res, override.httpStatus, override.body ?? { error: 'injected' })
      } else {
        sendJson(res, 200, { code: override.code, msg: override.msg ?? '' })
      }
      return
    }
    const app = state.apps.get(appId)
    if (!app || app.appSecret !== str(data.AppSecret)) {
      sendJson(res, 200, { code: 10014, msg: 'invalid credentials' })
      return
    }
    sendJson(res, 200, {
      code: 0,
      data: {
        URL: `ws://127.0.0.1:${state.port}/ws?device_id=dev_${appId}&service_id=1&app_id=${encodeURIComponent(appId)}`,
        ClientConfig: state.wsClientConfig
      }
    })
    return
  }
  if (path === '/open-apis/auth/v3/tenant_access_token/internal' && req.method === 'POST') {
    const data = readFakeRecord(body)
    const appId = str(data.app_id) ?? ''
    const app = state.apps.get(appId)
    if (!app || app.appSecret !== data.app_secret) {
      sendJson(res, 401, { code: 10014, msg: 'invalid app_secret' })
      return
    }
    const token = `tok_${appId}`
    state.tokens.set(token, appId)
    sendJson(res, 200, { code: 0, tenant_access_token: token, expire: 7200 })
    return
  }
  const appId = state.tokens.get((req.headers.authorization ?? '').replace(/^Bearer\s+/, ''))
  const app = appId ? state.apps.get(appId) : undefined
  if (!app) {
    sendJson(res, 401, { code: 99991663, msg: 'invalid token' })
    return
  }
  if (path === '/open-apis/bot/v3/info') {
    sendJson(res, 200, {
      code: 0,
      bot: {
        open_id: app.botOpenId,
        app_name: app.botName,
        activate_status: app.activateStatus ?? 2
      }
    })
    return
  }
  if (path === '/open-apis/im/v1/messages' && req.method === 'POST') {
    const data = readFakeRecord(body)
    const receiveId = str(data.receive_id) ?? ''
    const receiveIdType = url.searchParams.get('receive_id_type') ?? 'chat_id'
    // A bot sends to a user's open_id only into that user's p2p chat, which Lark names for them.
    const chatId = receiveIdType === 'open_id' ? `oc_p2p_${receiveId}` : receiveId
    const refusedCode = app.chatSendCodes?.[chatId]
    if (refusedCode !== undefined) {
      sendJson(res, 400, { code: refusedCode, msg: 'send refused for this chat' })
      return
    }
    const uuid = str(data.uuid)
    // Lark dedups a repeated uuid server-side: a retry/re-run returns the first card, not a second.
    const prior = uuid ? state.ops.find((op) => op.kind === 'send' && op.uuid === uuid) : undefined
    if (prior) {
      sendJson(res, 200, {
        code: 0,
        data: { message_id: prior.messageId, chat_id: chatId }
      })
      return
    }
    const messageId = state.nextMessageId('om_out')
    state.ops.push({
      kind: 'send',
      messageId,
      targetId: receiveId,
      receiveIdType,
      msgType: str(data.msg_type),
      content: str(data.content),
      uuid
    })
    sendJson(res, 200, { code: 0, data: { message_id: messageId, chat_id: chatId } })
    return
  }
  const replyMatch = /^\/open-apis\/im\/v1\/messages\/([^/]+)\/reply$/.exec(path)
  if (replyMatch && req.method === 'POST') {
    const data = readFakeRecord(body)
    if (app.recalledMessageIds?.includes(replyMatch[1] ?? '')) {
      sendJson(res, 400, { code: 230011, msg: 'The message was withdrawn.' })
      return
    }
    if (data.reply_in_thread === true && app.replyInThreadUnsupported) {
      sendJson(res, 400, { code: 230072, msg: 'reply_in_thread not supported in this chat' })
      return
    }
    const uuid = str(data.uuid)
    const prior = uuid ? state.ops.find((op) => op.kind === 'reply' && op.uuid === uuid) : undefined
    if (prior) {
      sendJson(res, 200, {
        code: 0,
        data: { message_id: prior.messageId, root_id: replyMatch[1] }
      })
      return
    }
    const messageId = state.nextMessageId('om_reply')
    const threadId = data.reply_in_thread === true ? `omt_${replyMatch[1]}` : undefined
    state.ops.push({
      kind: 'reply',
      messageId,
      targetId: replyMatch[1],
      msgType: str(data.msg_type),
      content: str(data.content),
      replyInThread: data.reply_in_thread === true,
      uuid
    })
    sendJson(res, 200, {
      code: 0,
      data: {
        message_id: messageId,
        root_id: replyMatch[1],
        ...(threadId ? { thread_id: threadId } : {})
      }
    })
    return
  }
  const reactionMatch = /^\/open-apis\/im\/v1\/messages\/([^/]+)\/reactions$/.exec(path)
  if (reactionMatch && req.method === 'POST') {
    if (app.reactionError) {
      sendJson(res, app.reactionError.httpStatus, {
        code: app.reactionError.code,
        msg: app.reactionError.msg
      })
      return
    }
    const data = readFakeRecord(body)
    const rt =
      typeof data.reaction_type === 'object' && data.reaction_type !== null
        ? data.reaction_type
        : {}
    const emojiType = 'emoji_type' in rt && typeof rt.emoji_type === 'string' ? rt.emoji_type : ''
    if (!VALID_LARK_EMOJI_TYPES.has(emojiType)) {
      sendJson(res, 400, { code: 231001, msg: 'reaction type is invalid.' })
      return
    }
    state.reactions.push({ messageId: reactionMatch[1]!, emojiType })
    sendJson(res, 200, { code: 0, data: { reaction_id: `rx_${state.reactions.length}` } })
    return
  }
  const msgMatch = /^\/open-apis\/im\/v1\/messages\/([^/]+)$/.exec(path)
  if (msgMatch && (req.method === 'PATCH' || req.method === 'DELETE')) {
    const data = req.method === 'PATCH' ? readFakeRecord(body) : {}
    state.ops.push({
      kind: req.method === 'PATCH' ? 'patch' : 'delete',
      messageId: msgMatch[1]!,
      ...(req.method === 'PATCH' ? { content: str(data.content) } : {})
    })
    sendJson(res, 200, { code: 0 })
    return
  }
  if (path === '/open-apis/im/v1/files' && req.method === 'POST') {
    const fileKey = `file_v2_${state.uploads.length + 1}`
    const nameMatch = /filename="([^"]+)"/.exec(body)
    state.uploads.push({ fileName: nameMatch?.[1] ?? 'file', fileKey })
    sendJson(res, 200, { code: 0, data: { file_key: fileKey } })
    return
  }
  if (path === '/open-apis/im/v1/chats' && req.method === 'GET') {
    sendJson(res, 200, {
      code: 0,
      data: {
        items: (app.chats ?? []).map((c) => ({ chat_id: c.chatId, name: c.name })),
        has_more: false
      }
    })
    return
  }
  const membersMatch = /^\/open-apis\/im\/v1\/chats\/([^/]+)\/members$/.exec(path)
  if (membersMatch && req.method === 'GET') {
    const chat = (app.chats ?? []).find((c) => c.chatId === membersMatch[1])
    sendJson(res, 200, {
      code: 0,
      data: {
        items: (chat?.members ?? []).map((m) => ({ member_id: m.openId, name: m.name })),
        has_more: false
      }
    })
    return
  }
  if (path === '/open-apis/im/v1/messages' && req.method === 'GET') {
    if (app.groupMsgMissing) {
      sendJson(res, 403, { code: 99991672, msg: 'missing im:message.group_msg' })
      return
    }
    sendJson(res, 200, { code: 0, data: { items: [], has_more: false } })
    return
  }
  sendJson(res, 404, { code: 404, msg: `unhandled ${req.method} ${path}` })
}
