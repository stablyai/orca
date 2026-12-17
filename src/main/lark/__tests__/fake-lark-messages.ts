// Stubbed Feishu/Lark GET /open-apis/im/v1/messages pagination and delay/error injection for tests.
import type { ServerResponse } from 'node:http'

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

export function handleFakeChatMembers(params: {
  app: {
    appId: string
    chats?: { chatId: string; members: { openId: string; name: string }[] }[]
    chatMembersPageSize?: number
    chatMembersError?: { httpStatus: number; code: number; msg: string }
  }
  chatId: string
  url: URL
  requests: { appId: string; chatId: string }[]
  res: ServerResponse
  sendJson: (res: ServerResponse, status: number, payload: unknown) => void
}): void {
  params.requests.push({ appId: params.app.appId, chatId: params.chatId })
  if (params.app.chatMembersError) {
    const { httpStatus, code, msg } = params.app.chatMembersError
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
    data: { items, has_more: hasMore, ...(hasMore ? { page_token: String(nextOffset) } : {}) }
  })
}

export function rejectMissingSendScope(
  app: { sendAsBotMissing?: boolean },
  res: ServerResponse,
  sendJson: (res: ServerResponse, status: number, payload: unknown) => void
): boolean {
  if (!app.sendAsBotMissing) {
    return false
  }
  sendJson(res, 400, {
    code: 99991672,
    msg: 'Access denied. One of the following scopes is required: [im:message:send_as_bot, im:message].'
  })
  return true
}

export function handleFakeHistoryHttp(params: {
  app: {
    appId: string
    groupMsgMissing?: boolean
    sendAsBotMissing?: boolean
    scopesError?: { httpStatus: number; code: number; msg: string }
    chats?: { chatId: string; name?: string; members: { openId: string; name: string }[] }[]
    chatMembersPageSize?: number
    chatMembersError?: { httpStatus: number; code: number; msg: string }
    threadMessages?: Record<string, Record<string, unknown>[]>
    listMessagesError?: { httpStatus: number; code: number; msg: string; delayMs?: number }
    listMessagesDelayMs?: number
  }
  path: string
  method: string | undefined
  url: URL
  listMessagesRequests: FakeLarkListMessagesRequest[]
  chatMemberRequests: { appId: string; chatId: string }[]
  res: ServerResponse
  sendJson: (res: ServerResponse, status: number, payload: unknown) => void
}): boolean {
  if (params.path === '/open-apis/im/v1/chats' && params.method === 'GET') {
    const items = (params.app.chats ?? []).map((c) => ({
      chat_id: c.chatId,
      name: c.name ?? c.chatId
    }))
    params.sendJson(params.res, 200, { code: 0, data: { items, has_more: false } })
    return true
  }
  if (params.path === '/open-apis/application/v6/scopes' && params.method === 'GET') {
    if (params.app.scopesError) {
      const { httpStatus, code, msg } = params.app.scopesError
      params.sendJson(params.res, httpStatus, { code, msg })
      return true
    }
    params.sendJson(params.res, 200, {
      code: 0,
      msg: 'success',
      data: {
        scopes: [
          {
            scope_name: 'im:message:send_as_bot',
            grant_status: params.app.sendAsBotMissing ? 2 : 1
          },
          { scope_name: 'im:message.group_msg', grant_status: params.app.groupMsgMissing ? 2 : 1 }
        ]
      }
    })
    return true
  }
  const membersMatch = /^\/open-apis\/im\/v1\/chats\/([^/]+)\/members$/.exec(params.path)
  if (membersMatch && params.method === 'GET') {
    handleFakeChatMembers({
      app: params.app,
      chatId: membersMatch[1]!,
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
