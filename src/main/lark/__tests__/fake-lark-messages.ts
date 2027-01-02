// Stubbed Feishu/Lark GET /open-apis/im/v1/messages pagination and delay/error injection for tests.
import type { ServerResponse } from 'node:http'

export function rejectOversizedLarkUuid(
  uuid: string | undefined,
  res: ServerResponse,
  sendJson: (res: ServerResponse, status: number, payload: unknown) => void
): boolean {
  if (uuid && uuid.length > 50) {
    sendJson(res, 400, { code: 99992402, msg: 'field validation failed' })
    return true
  }
  return false
}

export type FakeLarkListMessagesRequest = {
  appId: string
  containerIdType?: string
  containerId?: string
  sortType?: string
  pageSize?: string
  pageToken?: string
}

export function handleFakeListMessages(params: {
  app: {
    appId: string
    groupMsgMissing?: boolean
    threadMessages?: Record<string, Record<string, unknown>[]>
    listMessagesError?: { httpStatus: number; code: number; msg: string; delayMs?: number }
    listMessagesDelayMs?: number
  }
  url: URL
  requests: FakeLarkListMessagesRequest[]
  res: ServerResponse
  sendJson: (res: ServerResponse, status: number, payload: unknown) => void
}): void {
  const { app, url, requests, res, sendJson } = params
  const containerIdType = url.searchParams.get('container_id_type') ?? undefined
  const containerId = url.searchParams.get('container_id') ?? undefined
  const sortType = url.searchParams.get('sort_type') ?? undefined
  const pageSizeRaw = url.searchParams.get('page_size') ?? undefined
  const pageToken = url.searchParams.get('page_token') ?? undefined
  requests.push({
    appId: app.appId,
    containerIdType,
    containerId,
    sortType,
    pageSize: pageSizeRaw,
    pageToken
  })

  const respond = () => {
    if (app.listMessagesError) {
      sendJson(res, app.listMessagesError.httpStatus, {
        code: app.listMessagesError.code,
        msg: app.listMessagesError.msg
      })
      return
    }
    if (app.groupMsgMissing) {
      sendJson(res, 403, { code: 99991672, msg: 'missing im:message.group_msg' })
      return
    }
    const raw = containerId ? (app.threadMessages?.[containerId] ?? []) : []
    const ordered = sortType === 'ByCreateTimeDesc' ? raw.toReversed() : [...raw]
    const pageSize = Math.max(1, Number(pageSizeRaw) || 20)
    const offset = pageToken ? Math.max(0, Number(pageToken) || 0) : 0
    const items = ordered.slice(offset, offset + pageSize)
    const nextOffset = offset + items.length
    const hasMore = nextOffset < ordered.length
    sendJson(res, 200, {
      code: 0,
      data: { items, has_more: hasMore, ...(hasMore ? { page_token: String(nextOffset) } : {}) }
    })
  }
  const delayMs = app.listMessagesError?.delayMs ?? app.listMessagesDelayMs ?? 0
  if (delayMs > 0) {
    setTimeout(respond, delayMs).unref?.()
  } else {
    respond()
  }
}

export type FakeLarkChat = {
  chatId: string
  mode?: 'p2p'
  name?: string
  chatMode?: 'group' | 'topic' | 'p2p'
  groupMessageType?: 'chat' | 'thread'
  members: { openId: string; name: string }[]
  bots?: { openId: string; name: string; appId: string }[]
}

/** `/members` lists people alone, `/members/list` people and bots apart, as Feishu does. */
export function handleFakeChatMembers(params: {
  app: {
    appId: string
    chats?: FakeLarkChat[]
    chatMembersPageSize?: number
    chatMembersError?: { httpStatus: number; code: number; msg: string }
  }
  chatId: string
  withBots: boolean
  url: URL
  requests: { appId: string; chatId: string }[]
  res: ServerResponse
  sendJson: (res: ServerResponse, status: number, payload: unknown) => void
}): void {
  params.requests.push({ appId: params.app.appId, chatId: params.chatId })
  if (params.app.chatMembersError) {
    const { httpStatus, code, msg } = params.app.chatMembersError
    if (httpStatus === 0) {
      return // Lark never answers.
    }
    params.sendJson(params.res, httpStatus, { code, msg })
    return
  }
  const chat = (params.app.chats ?? []).find((c) => c.chatId === params.chatId)
  const all = (chat?.members ?? []).map((m) => ({ member_id: m.openId, name: m.name }))
  const pageSize = Math.max(
    1,
    params.app.chatMembersPageSize ?? (Number(params.url.searchParams.get('page_size')) || 100)
  )
  const pageToken = params.url.searchParams.get('page_token')
  const offset = pageToken ? Math.max(0, Number(pageToken) || 0) : 0
  const items = all.slice(offset, offset + pageSize)
  const nextOffset = offset + items.length
  const hasMore = nextOffset < all.length
  params.sendJson(params.res, 200, {
    code: 0,
    data: {
      ...(params.withBots
        ? {
            users: items,
            bots: hasMore
              ? []
              : (chat?.bots ?? []).map((b) => ({
                  member_id: b.openId,
                  name: b.name,
                  app_id: b.appId
                }))
          }
        : { items }),
      has_more: hasMore,
      ...(hasMore ? { page_token: String(nextOffset) } : {})
    }
  })
}

/** Feishu refuses a whole card over one tag of an id it can't find in the company. */
export function maybeRejectUnknownTag(
  app: { tenantIds?: string[] },
  content: string | undefined,
  res: ServerResponse,
  sendJson: (res: ServerResponse, status: number, payload: unknown) => void
): boolean {
  const prose = (content ?? '').replace(/`[^`]*`/g, '')
  const unknown = [...prose.matchAll(/<at id=([^> ]*)>/g)].find(
    ([, id]) => app.tenantIds && id !== 'all' && !app.tenantIds.includes(id!)
  )
  if (unknown) {
    sendJson(res, 400, { code: 230099, msg: 'there is an invalid user resource (at/person)' })
  }
  return Boolean(unknown)
}

export function maybeRejectSendMessage(
  app: {
    sendAsBotMissing?: boolean
    sendErrors?: {
      msgType?: string
      httpStatus: number
      code: number | null
      msg: string
      rawBody?: string
    }[]
  },
  msgType: string | undefined,
  res: ServerResponse,
  sendJson: (res: ServerResponse, status: number, payload: unknown) => void,
  checkSendErrors = true
): boolean {
  if (app.sendAsBotMissing) {
    sendJson(res, 400, {
      code: 99991672,
      msg: 'Access denied. One of the following scopes is required: [im:message:send_as_bot, im:message].'
    })
    return true
  }
  if (!checkSendErrors) {
    return false
  }
  const errIdx = app.sendErrors?.findIndex((e) => !e.msgType || e.msgType === msgType) ?? -1
  if (errIdx === -1) {
    return false
  }
  const err = app.sendErrors!.splice(errIdx, 1)[0]!
  if (err.rawBody !== undefined) {
    res.writeHead(err.httpStatus, { 'Content-Type': 'text/html' })
    res.end(err.rawBody)
    return true
  }
  sendJson(res, err.httpStatus, { code: err.code, msg: err.msg })
  return true
}

export function handleFakeHistoryHttp(params: {
  app: {
    appId: string
    groupMsgMissing?: boolean
    sendAsBotMissing?: boolean
    scopes?: { scope_name: string; grant_status: number }[]
    scopesError?: { httpStatus: number; code: number; msg: string }
    listChatsError?: { httpStatus: number; code: number; msg: string }
    fileUploadErrors?: { httpStatus: number; code: number; msg: string }[]
    chats?: FakeLarkChat[]
    chatMembersPageSize?: number
    chatMembersError?: { httpStatus: number; code: number; msg: string }
    threadMessages?: Record<string, Record<string, unknown>[]>
    listMessagesError?: { httpStatus: number; code: number; msg: string; delayMs?: number }
    listMessagesDelayMs?: number
  }
  path: string
  method: string | undefined
  body?: string
  url: URL
  uploads?: { fileName: string; fileKey: string }[]
  listMessagesRequests: FakeLarkListMessagesRequest[]
  chatMemberRequests: { appId: string; chatId: string }[]
  res: ServerResponse
  sendJson: (res: ServerResponse, status: number, payload: unknown) => void
}): boolean {
  if (params.path === '/open-apis/im/v1/files' && params.method === 'POST') {
    const err = params.app.fileUploadErrors?.shift()
    if (err) {
      params.sendJson(params.res, err.httpStatus, { code: err.code, msg: err.msg })
      return true
    }
    const uploads = params.uploads ?? []
    const fileKey = `file_v2_${uploads.length + 1}`
    const nameMatch = /filename="([^"]+)"/.exec(params.body ?? '')
    uploads.push({ fileName: nameMatch?.[1] ?? 'file', fileKey })
    params.sendJson(params.res, 200, { code: 0, data: { file_key: fileKey } })
    return true
  }
  if (params.path === '/open-apis/im/v1/chats' && params.method === 'GET') {
    if (params.app.listChatsError) {
      const { httpStatus, code, msg } = params.app.listChatsError
      params.sendJson(params.res, httpStatus, { code, msg })
      return true
    }
    const items = (params.app.chats ?? []).map((c) => ({
      chat_id: c.chatId,
      name: c.name ?? c.chatId
    }))
    params.sendJson(params.res, 200, { code: 0, data: { items, has_more: false } })
    return true
  }
  const chatMetaMatch = /^\/open-apis\/im\/v1\/chats\/([^/]+)$/.exec(params.path)
  if (chatMetaMatch && params.method === 'GET') {
    const chatId = decodeURIComponent(chatMetaMatch[1]!)
    const chat = (params.app.chats ?? []).find((c) => c.chatId === chatId)
    if (chat && (chat.chatMode !== undefined || chat.groupMessageType !== undefined)) {
      params.sendJson(params.res, 200, {
        code: 0,
        data: {
          chat_id: chatId,
          name: chat.name ?? chatId,
          chat_mode: chat.chatMode ?? 'group',
          group_message_type: chat.groupMessageType ?? 'chat'
        }
      })
      return true
    }
  }
  if (params.path === '/open-apis/application/v6/scopes' && params.method === 'GET') {
    if (params.app.scopesError) {
      const { httpStatus, code, msg } = params.app.scopesError
      params.sendJson(params.res, httpStatus, { code, msg })
      return true
    }
    const scopes = params.app.scopes ?? [
      { scope_name: 'im:message:send_as_bot', grant_status: params.app.sendAsBotMissing ? 2 : 1 },
      { scope_name: 'im:message.group_msg', grant_status: params.app.groupMsgMissing ? 2 : 1 }
    ]
    params.sendJson(params.res, 200, { code: 0, msg: 'success', data: { scopes } })
    return true
  }
  const chatId = /^\/open-apis\/im\/v1\/chats\/([^/]+)$/.exec(params.path)?.[1]
  if (chatId && params.method === 'GET') {
    const chat = params.app.chats?.find((entry) => entry.chatId === chatId)
    params.sendJson(
      params.res,
      chat ? 200 : 400,
      chat
        ? { code: 0, data: { name: chat.name, chat_mode: chat.mode ?? 'group' } }
        : { code: 232011, msg: 'not in chat' }
    )
    return true
  }
  const membersMatch = /^\/open-apis\/im\/v1\/chats\/([^/]+)\/members(\/list)?$/.exec(params.path)
  if (membersMatch && params.method === 'GET') {
    handleFakeChatMembers({
      app: params.app,
      chatId: membersMatch[1]!,
      withBots: Boolean(membersMatch[2]),
      url: params.url,
      requests: params.chatMemberRequests,
      res: params.res,
      sendJson: params.sendJson
    })
    return true
  }
  if (params.path === '/open-apis/im/v1/messages' && params.method === 'GET') {
    handleFakeListMessages({
      app: params.app,
      url: params.url,
      requests: params.listMessagesRequests,
      res: params.res,
      sendJson: params.sendJson
    })
    return true
  }
  return false
}
