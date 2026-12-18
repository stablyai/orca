import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import { isLarkQuotaExceededError, isLarkTransientError } from './lark-http-transport'
import { LarkApiError, LarkRestClient } from './lark-rest-client'

type RouteHandler = (req: IncomingMessage, body: string, res: ServerResponse) => void

async function startMockServer(handler: RouteHandler): Promise<{
  baseUrl: string
  close: () => Promise<void>
}> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => handler(req, Buffer.concat(chunks).toString('utf-8'), res))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Expected TCP address')
  }
  const { port } = address satisfies AddressInfo
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())))
  }
}

function sendJson(
  res: ServerResponse,
  status: number,
  payload: unknown,
  headers: Record<string, string> = {}
): void {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers })
  res.end(JSON.stringify(payload))
}

describe('LarkRestClient', () => {
  const closers: (() => Promise<void>)[] = []

  afterEach(async () => {
    setMainHttpClient(null)
    for (const close of closers.splice(0)) {
      await close()
    }
  })

  it('refreshes tenant_access_token proactively and retries once on expired token code 99991663', async () => {
    let tokenCalls = 0
    let botInfoCalls = 0
    let nowMs = 1_000_000

    const server = await startMockServer((req, _body, res) => {
      if (req.url === '/open-apis/auth/v3/tenant_access_token/internal') {
        tokenCalls += 1
        sendJson(res, 200, { code: 0, tenant_access_token: `tok_${tokenCalls}`, expire: 100 })
        return
      }
      if (req.url === '/open-apis/bot/v3/info') {
        botInfoCalls += 1
        const auth = req.headers.authorization
        if (botInfoCalls === 2 && auth === 'Bearer tok_1') {
          sendJson(res, 200, { code: 99991663, msg: 'tenant_access_token expired' })
          return
        }
        sendJson(res, 200, {
          code: 0,
          bot: { open_id: 'ou_bot_scout', app_name: 'Scout', activate_status: 2 }
        })
        return
      }
      sendJson(res, 404, { code: 404, msg: 'not found' })
    })
    closers.push(server.close)

    const client = new LarkRestClient({
      appId: 'cli_testapp00000001',
      appSecret: 'sec_test_1',
      region: 'lark',
      baseUrl: server.baseUrl,
      now: () => nowMs,
      sleep: async () => {}
    })

    const first = await client.getBotInfo()
    expect(first).toEqual({ openId: 'ou_bot_scout', appName: 'Scout', activateStatus: 2 })
    expect(tokenCalls).toBe(1)

    // Still cached before proactive refresh lead, but server rejects with 99991663 -> auto refreshes.
    const second = await client.getBotInfo()
    expect(second.openId).toBe('ou_bot_scout')
    expect(tokenCalls).toBe(2)

    // Advance past 80s proactive refresh window -> refreshes without failing first.
    nowMs += 85_000
    await client.getBotInfo()
    expect(tokenCalls).toBe(3)
  })

  it('backs off using x-ogw-ratelimit-reset on HTTP 429 / code 99991400 and preserves uuid idempotency', async () => {
    const sleeps: number[] = []
    const seenUuids: string[] = []
    let sendCalls = 0

    const server = await startMockServer((req, body, res) => {
      if (req.url === '/open-apis/auth/v3/tenant_access_token/internal') {
        sendJson(res, 200, { code: 0, tenant_access_token: 'tok_rl', expire: 7200 })
        return
      }
      if (req.url?.startsWith('/open-apis/im/v1/messages?receive_id_type=chat_id')) {
        sendCalls += 1
        const parsed: unknown = JSON.parse(body)
        if (
          typeof parsed === 'object' &&
          parsed !== null &&
          'uuid' in parsed &&
          typeof parsed.uuid === 'string'
        ) {
          seenUuids.push(parsed.uuid)
        }
        if (sendCalls === 1) {
          sendJson(
            res,
            429,
            { code: 99991400, msg: 'rate limited' },
            { 'x-ogw-ratelimit-reset': '2' }
          )
          return
        }
        sendJson(res, 200, { code: 0, data: { message_id: 'om_sent_1', chat_id: 'oc_1' } })
        return
      }
      sendJson(res, 404, { code: 404, msg: 'not found' })
    })
    closers.push(server.close)

    const client = new LarkRestClient({
      appId: 'cli_testapp00000001',
      appSecret: 'sec_test_1',
      region: 'feishu',
      baseUrl: server.baseUrl,
      sleep: async (ms) => {
        sleeps.push(ms)
      }
    })

    const sent = await client.sendMessage({
      receiveIdType: 'chat_id',
      receiveId: 'oc_1',
      msgType: 'text',
      content: JSON.stringify({ text: 'hello' }),
      uuid: 'idemp-key-1'
    })
    expect(sent.messageId).toBe('om_sent_1')
    expect(sleeps).toEqual([2_000])
    expect(seenUuids).toEqual(['idemp-key-1', 'idemp-key-1'])
    expect(client.lastErrors()).toHaveLength(1)
    expect(client.lastErrors()[0]).toMatchObject({ httpStatus: 429, code: 99991400 })
  })

  it('retries a rate-limited token fetch and reuses the token afterwards', async () => {
    let tokenCalls = 0
    const server = await startMockServer((req, _body, res) => {
      if (req.url === '/open-apis/auth/v3/tenant_access_token/internal') {
        tokenCalls += 1
        if (tokenCalls === 1) {
          sendJson(res, 429, { code: 99991400, msg: 'rate limited' })
          return
        }
        sendJson(res, 200, { code: 0, tenant_access_token: 'tok_rl2', expire: 7200 })
        return
      }
      sendJson(res, 200, { code: 0, bot: { open_id: 'ou_b', activate_status: 2 } })
    })
    closers.push(server.close)
    const client = new LarkRestClient({
      appId: 'cli_testapp00000001',
      appSecret: 'sec_test_1',
      region: 'feishu',
      baseUrl: server.baseUrl,
      sleep: async () => {}
    })
    await client.getBotInfo()
    await client.getBotInfo()
    expect(tokenCalls).toBe(2)
  })

  it('classifies pending admin approval vs connected vs auth error in probeAccess', async () => {
    let mode: 'connected' | 'pending_scope' | 'inactive_bot' | 'auth_error' | 'list_auth_error' =
      'connected'

    const server = await startMockServer((req, _body, res) => {
      if (req.url === '/open-apis/auth/v3/tenant_access_token/internal') {
        if (mode === 'auth_error') {
          sendJson(res, 401, { code: 10014, msg: 'invalid app_secret' })
          return
        }
        sendJson(res, 200, { code: 0, tenant_access_token: 'tok_probe', expire: 7200 })
        return
      }
      if (req.url === '/open-apis/bot/v3/info') {
        sendJson(res, 200, {
          code: 0,
          bot: {
            open_id: 'ou_bot_probe',
            app_name: 'Scout',
            activate_status: mode === 'inactive_bot' ? 1 : 2
          }
        })
        return
      }
      if (req.url?.startsWith('/open-apis/im/v1/chats')) {
        sendJson(res, 200, {
          code: 0,
          data: { items: [{ chat_id: 'oc_group_1', name: 'Eng' }], has_more: false }
        })
        return
      }
      if (req.url?.startsWith('/open-apis/im/v1/messages')) {
        if (mode === 'list_auth_error') {
          sendJson(res, 401, { code: 10014, msg: 'invalid token' })
          return
        }
        if (mode === 'pending_scope') {
          sendJson(res, 403, { code: 99991672, msg: 'Access denied: missing im:message.group_msg' })
          return
        }
        sendJson(res, 200, { code: 0, data: { items: [], has_more: false } })
        return
      }
      sendJson(res, 404, { code: 404, msg: 'not found' })
    })
    closers.push(server.close)

    const makeClient = () =>
      new LarkRestClient({
        appId: 'cli_testapp00000001',
        appSecret: 'sec_test_1',
        region: 'lark',
        baseUrl: server.baseUrl,
        sleep: async () => {}
      })

    mode = 'connected'
    expect(await makeClient().probeAccess()).toEqual({
      status: 'connected',
      botOpenId: 'ou_bot_probe',
      botName: 'Scout',
      groupMsgStatus: 'active',
      appEnabled: true
    })

    mode = 'pending_scope'
    expect(await makeClient().probeAccess()).toMatchObject({
      status: 'pending_admin',
      groupMsgStatus: 'pending_admin',
      appEnabled: true,
      errorCode: 99991672
    })

    mode = 'inactive_bot'
    expect(await makeClient().probeAccess()).toMatchObject({
      status: 'pending_enable',
      groupMsgStatus: 'pending_admin',
      appEnabled: false
    })

    mode = 'list_auth_error'
    expect(await makeClient().probeAccess()).toMatchObject({
      status: 'auth_error',
      botOpenId: 'ou_bot_probe',
      errorCode: 10014
    })

    mode = 'auth_error'
    expect(await makeClient().probeAccess()).toMatchObject({
      status: 'auth_error',
      errorCode: 10014
    })
  })

  it('supports replyInThread, patchCardMessage, deleteMessage, and uploadFile', async () => {
    const calls: string[] = []
    const server = await startMockServer((req, body, res) => {
      calls.push(`${req.method} ${req.url}`)
      if (req.url === '/open-apis/auth/v3/tenant_access_token/internal') {
        sendJson(res, 200, { code: 0, tenant_access_token: 'tok_ops', expire: 7200 })
        return
      }
      if (req.url === '/open-apis/im/v1/messages/om_root/reply' && req.method === 'POST') {
        const parsed: unknown = JSON.parse(body)
        expect(parsed).toMatchObject({ reply_in_thread: true })
        sendJson(res, 200, {
          code: 0,
          data: { message_id: 'om_reply_1', thread_id: 'omt_thread_1', root_id: 'om_root' }
        })
        return
      }
      if (req.url === '/open-apis/im/v1/messages/om_reply_1' && req.method === 'PATCH') {
        sendJson(res, 200, { code: 0 })
        return
      }
      if (req.url === '/open-apis/im/v1/messages/om_reply_1' && req.method === 'DELETE') {
        sendJson(res, 200, { code: 0 })
        return
      }
      if (req.url === '/open-apis/im/v1/files' && req.method === 'POST') {
        expect(body).toContain('reply.md')
        sendJson(res, 200, { code: 0, data: { file_key: 'file_v2_abc' } })
        return
      }
      sendJson(res, 404, { code: 404, msg: 'not found' })
    })
    closers.push(server.close)

    const client = new LarkRestClient({
      appId: 'cli_testapp00000001',
      appSecret: 'sec_test_1',
      region: 'lark',
      baseUrl: server.baseUrl
    })

    const reply = await client.replyMessage({
      messageId: 'om_root',
      msgType: 'interactive',
      content: { schema: '2.0' },
      replyInThread: true
    })
    expect(reply).toEqual({
      messageId: 'om_reply_1',
      threadId: 'omt_thread_1',
      rootId: 'om_root',
      chatId: undefined
    })

    await client.patchCardMessage('om_reply_1', { schema: '2.0' })
    await client.deleteMessage('om_reply_1')
    const uploaded = await client.uploadFile({
      fileName: 'reply.md',
      fileType: 'stream',
      bytes: Buffer.from('# Long response\n', 'utf-8')
    })
    expect(uploaded.fileKey).toBe('file_v2_abc')
    await expect(client.deleteMessage('om_missing')).rejects.toBeInstanceOf(LarkApiError)
    expect(calls).toContain('PATCH /open-apis/im/v1/messages/om_reply_1')
    expect(calls).toContain('DELETE /open-apis/im/v1/messages/om_reply_1')
  })

  it('routes default REST calls through the proxy-aware main HTTP client', async () => {
    const paths: string[] = []
    setMainHttpClient({
      proxySession: () => null,
      fetch: async (url) => {
        paths.push(new URL(url).pathname)
        const body = url.endsWith('/tenant_access_token/internal')
          ? { code: 0, tenant_access_token: 'tok_proxy', expire: 7200 }
          : { code: 0, bot: { open_id: 'ou_bot_proxy', app_name: 'ProxyBot', activate_status: 2 } }
        return new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
      }
    })
    const client = new LarkRestClient({
      appId: 'cli_testapp00000099',
      appSecret: 'sec_test_99',
      region: 'lark',
      baseUrl: 'https://lark-api.invalid'
    })

    expect(await client.getBotInfo()).toEqual({
      openId: 'ou_bot_proxy',
      appName: 'ProxyBot',
      activateStatus: 2
    })
    expect(paths).toEqual([
      '/open-apis/auth/v3/tenant_access_token/internal',
      '/open-apis/bot/v3/info'
    ])
  })

  it('does not retry monthly quota 99991403 in-request while keeping other 429 retries unchanged', async () => {
    const sleeps: number[] = []
    let sendCalls = 0
    let mode: 'quota_429' | 'quota_200' | 'rate_429' = 'quota_429'

    const client = new LarkRestClient({
      appId: 'cli_quota_test_0001',
      appSecret: 'sec_quota_test_1',
      region: 'feishu',
      fetchImpl: async (input) => {
        const url = new URL(String(input))
        if (url.pathname.includes('/tenant_access_token/')) {
          return new Response(
            JSON.stringify({ code: 0, tenant_access_token: 'tok_q1', expire: 7200 }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        }
        sendCalls += 1
        if (mode === 'quota_429') {
          return new Response(JSON.stringify({ code: 99991403, msg: 'monthly quota exceeded' }), {
            status: 429,
            headers: { 'content-type': 'application/json' }
          })
        }
        if (mode === 'quota_200') {
          return new Response(JSON.stringify({ code: 99991403, msg: 'monthly quota exceeded' }), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          })
        }
        return new Response(JSON.stringify({ code: 99991400, msg: 'rate limited' }), {
          status: 429,
          headers: { 'content-type': 'application/json' }
        })
      },
      sleep: async (ms) => {
        sleeps.push(ms)
      }
    })

    const send = () =>
      client.sendMessage({
        receiveIdType: 'chat_id',
        receiveId: 'oc_quota_1',
        msgType: 'text',
        content: JSON.stringify({ text: 'hello' })
      })

    // HTTP 429 + code 99991403: zero in-request retries, stays transient for callers.
    const err429 = await send().catch((e: unknown) => e)
    expect(err429).toBeInstanceOf(LarkApiError)
    expect(isLarkQuotaExceededError(err429)).toBe(true)
    expect(isLarkTransientError(err429)).toBe(true)
    expect(sendCalls).toBe(1)
    expect(sleeps).toEqual([])

    // HTTP 200 + code 99991403: also zero in-request retries and transient.
    mode = 'quota_200'
    sendCalls = 0
    const err200 = await send().catch((e: unknown) => e)
    expect(isLarkQuotaExceededError(err200)).toBe(true)
    expect(isLarkTransientError(err200)).toBe(true)
    expect(sendCalls).toBe(1)
    expect(sleeps).toEqual([])

    // Other 429 (99991400): keeps existing 3 in-request retries (1s, 2s, 4s).
    mode = 'rate_429'
    sendCalls = 0
    await expect(send()).rejects.toBeInstanceOf(LarkApiError)
    expect(sendCalls).toBe(4)
    expect(sleeps).toEqual([1_000, 2_000, 4_000])
  })
})
