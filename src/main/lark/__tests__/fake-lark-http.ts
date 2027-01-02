// HTTP Open API routes for FakeLarkServer (auth, bot info, messages, reactions, files, chats).
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { FakeLarkHttpState } from './fake-lark-http-types'
import {
  handleFakeHistoryHttp,
  maybeRejectSendMessage,
  maybeRejectUnknownTag,
  rejectOversizedLarkUuid
} from './fake-lark-messages'

export type {
  FakeLarkAppConfig,
  FakeLarkEndpointOverride,
  FakeLarkPushAck,
  FakeLarkResource,
  FakeLarkWsClientConfig,
  RecordedMessageOp
} from './fake-lark-http-types'

/** Subset of official Lark emoji_type keys from /server-docs/im-v1/message-reaction/emojis-introduce. */
const VALID_LARK_EMOJI_TYPES = new Set(
  'OK THUMBSUP ThumbsDown DONE SMILE THINKING GLANCE Typing Get OnIt CheckMark HEART'.split(' ')
)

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
    return sendJson(res, 200, {
      code: 0,
      data: {
        URL: `ws://127.0.0.1:${state.port}/ws?device_id=dev_${appId}&service_id=1&app_id=${encodeURIComponent(appId)}`,
        ClientConfig: state.wsClientConfig
      }
    })
  }
  if (path === '/open-apis/auth/v3/tenant_access_token/internal' && req.method === 'POST') {
    const data = readFakeRecord(body)
    const appId = str(data.app_id) ?? ''
    const app = state.apps.get(appId)
    if (!app || app.appSecret !== data.app_secret) {
      return sendJson(res, 401, { code: 10014, msg: 'invalid app_secret' })
    }
    const token = `tok_${appId}`
    state.tokens.set(token, appId)
    return sendJson(res, 200, { code: 0, tenant_access_token: token, expire: 7200 })
  }
  const appId = state.tokens.get((req.headers.authorization ?? '').replace(/^Bearer\s+/, ''))
  const app = appId ? state.apps.get(appId) : undefined
  if (!app) {
    return sendJson(res, 401, { code: 99991663, msg: 'invalid token' })
  }
  if (path === '/open-apis/bot/v3/info') {
    return sendJson(res, 200, {
      code: 0,
      bot: {
        open_id: app.botOpenId,
        app_name: app.botName,
        activate_status: app.activateStatus ?? 2
      }
    })
  }
  if (path === '/open-apis/im/v1/messages' && req.method === 'POST') {
    const data = readFakeRecord(body)
    const msgType = str(data.msg_type)
    if (
      rejectOversizedLarkUuid(str(data.uuid), res, sendJson) ||
      maybeRejectSendMessage(app, msgType, res, sendJson) ||
      maybeRejectUnknownTag(app, str(data.content), res, sendJson)
    ) {
      return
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
      msgType,
      content: str(data.content),
      uuid
    })
    return sendJson(res, 200, {
      code: 0,
      data: { message_id: messageId, chat_id: data.receive_id, create_time: String(Date.now()) }
    })
  }
  if (path === '/open-apis/ephemeral/v1/send' && req.method === 'POST') {
    const refused = app.privateCardErrors?.shift()
    if (refused) {
      return sendJson(res, refused.httpStatus, { code: refused.code, msg: refused.msg })
    }
    const data = readFakeRecord(body)
    const messageId = state.nextMessageId('om_private')
    state.ops.push({
      kind: 'private',
      messageId,
      targetId: `${str(data.chat_id)}:${str(data.open_id)}`,
      content: JSON.stringify(data.card)
    })
    return sendJson(res, 200, { code: 0, data: { message_id: messageId } })
  }
  const replyMatch = /^\/open-apis\/im\/v1\/messages\/([^/]+)\/reply$/.exec(path)
  if (replyMatch && req.method === 'POST') {
    const data = readFakeRecord(body)
    if (
      rejectOversizedLarkUuid(str(data.uuid), res, sendJson) ||
      maybeRejectSendMessage(app, undefined, res, sendJson, false) ||
      maybeRejectUnknownTag(app, str(data.content), res, sendJson)
    ) {
      return
    }
    if (app.recalledMessageIds?.includes(replyMatch[1] ?? '')) {
      return sendJson(res, 400, { code: 230011, msg: 'The message was withdrawn.' })
    }
    if (app.replyError) {
      const { httpStatus, code, msg } = app.replyError
      app.replyError = undefined
      return sendJson(res, httpStatus, { code, msg })
    }
    if (data.reply_in_thread === true && app.replyInThreadUnsupported) {
      return sendJson(res, 400, { code: 230072, msg: 'reply_in_thread not supported in this chat' })
    }
    const uuid = str(data.uuid)
    const duplicate = uuid ? state.ops.find((op) => op.kind === 'reply' && op.uuid === uuid) : null
    const fault = app.replyFaultsFor?.test(uuid ?? '') ? app.replyFaults?.shift() : undefined
    if (fault === 'failed') {
      return sendJson(res, 502, { msg: 'bad gateway' })
    }
    const answer = (payload: unknown): void => {
      const status = fault === 'lost' ? 502 : 200
      void Promise.resolve(fault).then(() => sendJson(res, status, payload))
    }
    if (duplicate) {
      return answer({
        code: 0,
        data: {
          message_id: duplicate.messageId,
          root_id: replyMatch[1],
          ...(duplicate.replyInThread ? { thread_id: `omt_${replyMatch[1]}` } : {})
        }
      })
    }
    const messageId = state.nextMessageId('om_reply')
    state.ops.push({
      kind: 'reply',
      messageId,
      targetId: replyMatch[1],
      msgType: str(data.msg_type),
      content: str(data.content),
      replyInThread: data.reply_in_thread === true,
      uuid
    })
    return answer({
      code: 0,
      data: {
        message_id: messageId,
        root_id: replyMatch[1],
        create_time: String(Date.now()),
        ...(data.reply_in_thread === true ? { thread_id: `omt_${replyMatch[1]}` } : {})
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
  if (msgMatch && req.method === 'GET') {
    const messageId = decodeURIComponent(msgMatch[1]!)
    state.getMessageRequests.push({ appId: app.appId, messageId })
    if (app.getMessageError) {
      const { httpStatus, code, msg } = app.getMessageError
      return sendJson(res, httpStatus, { code, msg })
    }
    const items = app.messagesById?.[messageId] ?? []
    return sendJson(res, 200, { code: 0, data: { items } })
  }
  if (msgMatch && ['PATCH', 'PUT', 'DELETE'].includes(req.method ?? '')) {
    if (req.method === 'PATCH' && app.patchError) {
      const { httpStatus, code, msg } = app.patchError
      return sendJson(res, httpStatus, { code, msg })
    }
    const edits = req.method !== 'DELETE'
    state.ops.push({
      kind: edits ? 'patch' : 'delete',
      messageId: msgMatch[1]!,
      ...(edits ? { content: str(readFakeRecord(body).content) } : {})
    })
    return sendJson(res, 200, { code: 0 })
  }
  if (path === '/open-apis/im/v1/files' && req.method === 'POST') {
    const err = app.fileUploadErrors?.shift()
    if (err) {
      return sendJson(res, err.httpStatus, { code: err.code, msg: err.msg })
    }
    const fileKey = `file_v2_${state.uploads.length + 1}`
    const nameMatch = /filename="([^"]+)"/.exec(body)
    const typeMatch = /name="file_type"\r?\n\r?\n([^\r\n]+)/.exec(body)
    state.uploads.push({
      fileName: nameMatch?.[1] ?? 'file',
      fileKey,
      ...(typeMatch?.[1] ? { fileType: typeMatch[1] } : {})
    })
    return sendJson(res, 200, { code: 0, data: { file_key: fileKey } })
  }
  if (path === '/open-apis/im/v1/images' && req.method === 'POST') {
    const err = app.imageUploadErrors?.shift()
    if (err) {
      return sendJson(res, err.httpStatus, { code: err.code, msg: err.msg })
    }
    const imageKey = `img_v2_${state.imageUploads.length + 1}`
    const nameMatch = /filename="([^"]+)"/.exec(body)
    state.imageUploads.push({ fileName: nameMatch?.[1] ?? 'image', imageKey })
    return sendJson(res, 200, { code: 0, data: { image_key: imageKey } })
  }
  if (
    handleFakeHistoryHttp({
      app,
      path,
      method: req.method,
      body,
      url: new URL(req.url ?? '/', state.baseUrl),
      uploads: state.uploads,
      listMessagesRequests: state.listMessagesRequests,
      chatMemberRequests: state.chatMemberRequests,
      res,
      sendJson
    })
  ) {
    return
  }
  sendJson(res, 404, { code: 404, msg: `unhandled ${req.method} ${path}` })
}
