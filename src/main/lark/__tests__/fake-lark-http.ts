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
  reactionError?: { httpStatus: number; code: number; msg: string }
  deleteReactionError?: { httpStatus: number; code: number; msg: string }
  patchError?: { httpStatus: number; code: number; msg: string }
  sendErrors?: { msgType?: string; httpStatus: number; code: number; msg: string }[]
  chats?: { chatId: string; name: string; members: { openId: string; name: string }[] }[]
}

/** Subset of official Lark emoji_type keys from /server-docs/im-v1/message-reaction/emojis-introduce. */
const VALID_LARK_EMOJI_TYPES = new Set(
  'OK THUMBSUP DONE SMILE THINKING GLANCE Typing Get OnIt CheckMark HEART'.split(' ')
)

export type RecordedMessageOp = {
  kind: 'send' | 'reply' | 'patch' | 'delete'
  messageId: string
  targetId?: string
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

export type FakeLarkPushAck = {
  ackCode: number
  ackData: unknown
  latencyMs: number
  bizRt?: string
  seqId: bigint
  logId: bigint
  payloadEncoding?: string
  payloadType?: string
}

export type FakeLarkResource = {
  bytes: Buffer
  contentType?: string
  status?: number
  headers?: Record<string, string>
}

export type FakeLarkHttpState = {
  baseUrl: string
  port: number
  apps: Map<string, FakeLarkAppConfig>
  tokens: Map<string, string>
  ops: RecordedMessageOp[]
  reactions: { messageId: string; emojiType: string }[]
  deletedReactions: { messageId: string; reactionId: string }[]
  uploads: { fileName: string; fileKey: string }[]
  resources: Map<string, FakeLarkResource>
  resourceRequests: { messageId: string; fileKey: string; type?: string }[]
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
  const path = new URL(req.url ?? '/', state.baseUrl).pathname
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
    const msgType = str(data.msg_type)
    const errIdx = app.sendErrors?.findIndex((e) => !e.msgType || e.msgType === msgType) ?? -1
    if (errIdx !== -1) {
      const err = app.sendErrors!.splice(errIdx, 1)[0]!
      return sendJson(res, err.httpStatus, { code: err.code, msg: err.msg })
    }
    const uuid = str(data.uuid)
    const duplicate = uuid ? state.ops.find((op) => op.kind === 'send' && op.uuid === uuid) : null
    if (duplicate) {
      return sendJson(res, 200, {
        code: 0,
        data: { message_id: duplicate.messageId, chat_id: data.receive_id }
      })
    }
    const receiveIdType =
      new URL(req.url ?? '/', state.baseUrl).searchParams.get('receive_id_type') ?? undefined
    const messageId = state.nextMessageId('om_out')
    state.ops.push({
      kind: 'send',
      messageId,
      targetId: str(data.receive_id),
      receiveIdType,
      msgType: str(data.msg_type),
      content: str(data.content),
      uuid
    })
    return sendJson(res, 200, {
      code: 0,
      data: { message_id: messageId, chat_id: data.receive_id }
    })
  }
  const replyMatch = /^\/open-apis\/im\/v1\/messages\/([^/]+)\/reply$/.exec(path)
  if (replyMatch && req.method === 'POST') {
    const data = readFakeRecord(body)
    if (app.recalledMessageIds?.includes(replyMatch[1] ?? '')) {
      return sendJson(res, 400, { code: 230011, msg: 'The message was withdrawn.' })
    }
    if (data.reply_in_thread === true && app.replyInThreadUnsupported) {
      return sendJson(res, 400, { code: 230072, msg: 'reply_in_thread not supported in this chat' })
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
      uuid: str(data.uuid)
    })
    return sendJson(res, 200, {
      code: 0,
      data: {
        message_id: messageId,
        root_id: replyMatch[1],
        ...(threadId ? { thread_id: threadId } : {})
      }
    })
  }
  const reactionMatch = /^\/open-apis\/im\/v1\/messages\/([^/]+)\/reactions$/.exec(path)
  if (reactionMatch && req.method === 'POST') {
    if (app.reactionError) {
      const { httpStatus, code, msg } = app.reactionError
      return sendJson(res, httpStatus, { code, msg })
    }
    const data = readFakeRecord(body)
    const rt =
      typeof data.reaction_type === 'object' && data.reaction_type ? data.reaction_type : {}
    const emojiType = 'emoji_type' in rt && typeof rt.emoji_type === 'string' ? rt.emoji_type : ''
    if (!VALID_LARK_EMOJI_TYPES.has(emojiType)) {
      return sendJson(res, 400, { code: 231001, msg: 'reaction type is invalid.' })
    }
    state.reactions.push({ messageId: reactionMatch[1]!, emojiType })
    return sendJson(res, 200, { code: 0, data: { reaction_id: `rx_${state.reactions.length}` } })
  }
  const deleteReactionMatch = /^\/open-apis\/im\/v1\/messages\/([^/]+)\/reactions\/([^/]+)$/.exec(
    path
  )
  if (deleteReactionMatch && req.method === 'DELETE') {
    if (app.deleteReactionError) {
      const { httpStatus, code, msg } = app.deleteReactionError
      return sendJson(res, httpStatus, { code, msg })
    }
    state.deletedReactions.push({
      messageId: decodeURIComponent(deleteReactionMatch[1]!),
      reactionId: decodeURIComponent(deleteReactionMatch[2]!)
    })
    return sendJson(res, 200, { code: 0, data: {} })
  }
  const resourceMatch = /^\/open-apis\/im\/v1\/messages\/([^/]+)\/resources\/([^/]+)$/.exec(path)
  if (resourceMatch && req.method === 'GET') {
    const messageId = decodeURIComponent(resourceMatch[1]!)
    const fileKey = decodeURIComponent(resourceMatch[2]!)
    const type = new URL(req.url ?? '/', state.baseUrl).searchParams.get('type') ?? undefined
    state.resourceRequests.push({ messageId, fileKey, type })
    const resource = state.resources.get(`${messageId}:${fileKey}`)
    if (!resource) {
      return sendJson(res, 404, { code: 234008, msg: 'resource not found' })
    }
    res.writeHead(resource.status ?? 200, {
      'Content-Type': resource.contentType ?? 'application/octet-stream',
      ...resource.headers
    })
    return void res.end(resource.bytes)
  }
  const msgMatch = /^\/open-apis\/im\/v1\/messages\/([^/]+)$/.exec(path)
  if (msgMatch && (req.method === 'PATCH' || req.method === 'DELETE')) {
    if (req.method === 'PATCH' && app.patchError) {
      const { httpStatus, code, msg } = app.patchError
      return sendJson(res, httpStatus, { code, msg })
    }
    const data = req.method === 'PATCH' ? readFakeRecord(body) : {}
    state.ops.push({
      kind: req.method === 'PATCH' ? 'patch' : 'delete',
      messageId: msgMatch[1]!,
      ...(req.method === 'PATCH' ? { content: str(data.content) } : {})
    })
    return sendJson(res, 200, { code: 0 })
  }
  if (path === '/open-apis/im/v1/files' && req.method === 'POST') {
    const fileKey = `file_v2_${state.uploads.length + 1}`
    const nameMatch = /filename="([^"]+)"/.exec(body)
    state.uploads.push({ fileName: nameMatch?.[1] ?? 'file', fileKey })
    return sendJson(res, 200, { code: 0, data: { file_key: fileKey } })
  }
  if (path === '/open-apis/im/v1/chats' && req.method === 'GET') {
    const items = (app.chats ?? []).map((c) => ({ chat_id: c.chatId, name: c.name }))
    return sendJson(res, 200, { code: 0, data: { items, has_more: false } })
  }
  const membersMatch = /^\/open-apis\/im\/v1\/chats\/([^/]+)\/members$/.exec(path)
  if (membersMatch && req.method === 'GET') {
    const chat = (app.chats ?? []).find((c) => c.chatId === membersMatch[1])
    const items = (chat?.members ?? []).map((m) => ({ member_id: m.openId, name: m.name }))
    return sendJson(res, 200, { code: 0, data: { items, has_more: false } })
  }
  if (path === '/open-apis/im/v1/messages' && req.method === 'GET') {
    if (app.groupMsgMissing) {
      return sendJson(res, 403, { code: 99991672, msg: 'missing im:message.group_msg' })
    }
    return sendJson(res, 200, { code: 0, data: { items: [], has_more: false } })
  }
  sendJson(res, 404, { code: 404, msg: `unhandled ${req.method} ${path}` })
}
