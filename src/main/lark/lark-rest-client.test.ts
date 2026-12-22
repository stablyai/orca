import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import {
  isLarkQuotaExceededError,
  isLarkTransientError,
  LarkQuotaPausedError
} from './lark-http-transport'
import { LarkApiError, LarkRestClient } from './lark-rest-client'
import { LarkProgressRecovery } from './lark-progress-recovery'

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
    vi.useRealTimers()
    setMainHttpClient(null)
    for (const close of closers.splice(0)) {
      await close()
    }
  })

  it.each([
    { stop: false, pending: [] },
    { stop: true, pending: ['ct_early'] }
  ])(
    'recovers an early bubble after a transient closure failure unless stopped: $stop',
    async ({ stop, pending }) => {
      vi.useFakeTimers()
      let unavailable = true
      const completed: string[] = []
      const client = new LarkRestClient({
        appId: 'cli_progress_recovery',
        appSecret: 'sec_fixture',
        region: 'feishu',
        fetchImpl: async (input) => {
          const url = new URL(String(input))
          if (url.pathname.includes('/tenant_access_token/')) {
            return Response.json({ code: 0, tenant_access_token: 'tok_fixture', expire: 7200 })
          }
          if (url.pathname.includes('/complete/')) {
            if (unavailable) {
              return Response.json({ code: 503, msg: 'unavailable' }, { status: 503 })
            }
            completed.push(`${url.pathname}${url.search}`)
            return Response.json({ code: 0 })
          }
          return Response.json({ code: 0, data: { cot_id: 'ct_early', message_id: 'om_early' } })
        }
      })
      const recovery = new LarkProgressRecovery(() => {})
      client.nativeProgress.attach(recovery)
      try {
        const bubble = await client.nativeProgress.create('oc_chat')
        await client.nativeProgress.finish(bubble.cotId, bubble.messageId, 'done')
        expect(recovery.snapshot()).toEqual([
          {
            appId: 'cli_progress_recovery',
            cotId: 'ct_early',
            messageId: 'om_early',
            createdAt: expect.any(Number),
            reason: 'done'
          }
        ])
        unavailable = false
        if (stop) {
          client.nativeProgress.stop()
        }
        await vi.runOnlyPendingTimersAsync()
        expect(recovery.snapshot().map((entry) => entry.cotId)).toEqual(pending)
        expect(completed).toEqual(
          stop
            ? []
            : ['/open-apis/im/v1/message_cot/complete/ct_early?message_id=om_early&reason=done']
        )
      } finally {
        client.nativeProgress.stop()
      }
    }
  )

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

  it('does not retry monthly quota 99991403 in-request, gates all request kinds while paused, handles the in-flight success race, and keeps other 429 retries unchanged', async () => {
    const HOUR_MS = 60 * 60 * 1_000
    let nowMs = Date.UTC(2026, 11, 18, 0, 0, 0)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    warnSpy.mockClear()

    try {
      const makeClient = (
        appId: string,
        handler: (url: URL, method: string) => Promise<Response> | Response,
        sleeps: number[] = []
      ) =>
        new LarkRestClient({
          appId,
          appSecret: 'sec_quota_test_1',
          region: 'feishu',
          now: () => nowMs,
          fetchImpl: async (input, init) => {
            const url = new URL(String(input))
            if (url.pathname.includes('/tenant_access_token/')) {
              return new Response(
                JSON.stringify({ code: 0, tenant_access_token: 'tok_q1', expire: 7200 }),
                { status: 200, headers: { 'content-type': 'application/json' } }
              )
            }
            return handler(url, init?.method ?? 'GET')
          },
          sleep: async (ms) => {
            sleeps.push(ms)
          }
        })

      const optional = makeClient('cli_progress_1', (url) => {
        const result = url.pathname.endsWith('message_cot')
          ? { code: 99991403 }
          : { code: 0, data: { message_id: 'om_final' } }
        return Response.json(result)
      })
      await expect(optional.nativeProgress.create('oc_chat')).rejects.toMatchObject({
        code: 99991403
      })
      await expect(optional.nativeProgress.create('oc_chat')).rejects.toBeInstanceOf(
        LarkQuotaPausedError
      )
      expect(optional.quotaPause()).toBeNull()
      await expect(
        optional.sendMessage({
          receiveIdType: 'chat_id',
          receiveId: 'oc_chat',
          msgType: 'text',
          content: 'answer'
        })
      ).resolves.toMatchObject({ messageId: 'om_final' })

      // 1. HTTP 429 + 99991403: 0 in-request retries, pauses all request kinds without hitting Feishu.
      const sleeps1: number[] = []
      let hits1 = 0
      const client1 = makeClient(
        'cli_quota_test_0001',
        () => {
          hits1 += 1
          return new Response(JSON.stringify({ code: 99991403, msg: 'monthly quota exceeded' }), {
            status: 429,
            headers: { 'content-type': 'application/json' }
          })
        },
        sleeps1
      )
      const err429 = await client1
        .sendMessage({
          receiveIdType: 'chat_id',
          receiveId: 'oc_quota_1',
          msgType: 'text',
          content: JSON.stringify({ text: 'hello' })
        })
        .catch((e: unknown) => e)
      expect(err429).toBeInstanceOf(LarkApiError)
      expect(isLarkQuotaExceededError(err429)).toBe(true)
      expect(isLarkTransientError(err429)).toBe(true)
      expect(hits1).toBe(1)
      expect(sleeps1).toEqual([])
      expect(client1.quotaPause()).toBe(HOUR_MS)

      // Every request kind (JSON, multipart upload, binary download) fails fast with LarkQuotaPausedError.
      const gatedCalls: Promise<unknown>[] = [
        client1.sendMessage({
          receiveIdType: 'chat_id',
          receiveId: 'oc_quota_1',
          msgType: 'text',
          content: '{}'
        }),
        client1.replyMessage({ messageId: 'om_1', msgType: 'text', content: '{}' }),
        client1.patchCardMessage('om_1', { schema: '2.0' }),
        client1.deleteMessage('om_1'),
        client1.addReaction('om_1', 'OnIt'),
        client1.deleteReaction('om_1', 'rx_1'),
        client1.uploadImage({ fileName: 'a.png', bytes: Buffer.from([1]) }),
        client1.uploadFile({ fileName: 'a.txt', fileType: 'stream', bytes: Buffer.from('x') }),
        client1.listMessages({ containerId: 'oc_quota_1' }),
        client1.downloadMessageResource({
          messageId: 'om_1',
          fileKey: 'fk_1',
          type: 'file',
          maxBytes: 1024
        })
      ]
      for (const pending of gatedCalls) {
        const err = await pending.catch((e: unknown) => e)
        expect(err).toBeInstanceOf(LarkQuotaPausedError)
        expect(isLarkQuotaExceededError(err)).toBe(true)
        expect(isLarkTransientError(err)).toBe(true)
      }
      expect(hits1).toBe(1)

      // 2. HTTP 200 + 99991403: also 0 in-request retries and starts pause.
      let hits200 = 0
      const client200 = makeClient('cli_quota_test_0002', () => {
        hits200 += 1
        return new Response(JSON.stringify({ code: 99991403, msg: 'monthly quota exceeded' }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
      })
      const err200 = await client200.patchCardMessage('om_2', {}).catch((e: unknown) => e)
      expect(isLarkQuotaExceededError(err200)).toBe(true)
      expect(isLarkTransientError(err200)).toBe(true)
      expect(hits200).toBe(1)
      expect(client200.quotaPause()).not.toBeNull()

      // 3. In-flight success race: a request started before a 99991403 refusal cannot end the pause
      // or reset the backoff ladder when it succeeds afterwards.
      const slowGate = Promise.withResolvers<Response>()
      let raceCalls = 0
      let raceMode: 'quota' | 'ok' = 'quota'
      const raceClient = makeClient('cli_quota_race_0001', () => {
        raceCalls += 1
        if (raceCalls === 1) {
          return slowGate.promise
        }
        return raceMode === 'quota'
          ? new Response(JSON.stringify({ code: 99991403, msg: 'monthly quota exceeded' }), {
              status: 429,
              headers: { 'content-type': 'application/json' }
            })
          : new Response(JSON.stringify({ code: 0, data: { message_id: 'om_ok' } }), {
              status: 200,
              headers: { 'content-type': 'application/json' }
            })
      })
      const inFlightSuccess = raceClient.patchCardMessage('om_slow', {})
      await Promise.resolve()
      await expect(raceClient.patchCardMessage('om_refused', {})).rejects.toBeInstanceOf(
        LarkApiError
      )
      expect(raceClient.quotaPause()).toBe(HOUR_MS)

      // Slow request now completes successfully — pause must remain active and ladder must not reset.
      slowGate.resolve(
        new Response(JSON.stringify({ code: 0, data: {} }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
      )
      await inFlightSuccess
      expect(raceClient.quotaPause()).toBe(HOUR_MS)
      await expect(raceClient.deleteMessage('om_blocked')).rejects.toBeInstanceOf(
        LarkQuotaPausedError
      )

      // After 1h expires, another refusal must advance to 2h (proving the racing success did not reset).
      nowMs += HOUR_MS
      await expect(raceClient.patchCardMessage('om_refused_2', {})).rejects.toBeInstanceOf(
        LarkApiError
      )
      expect(raceClient.quotaPause()).toBe(2 * HOUR_MS)

      // After 2h expires, a wall-clock jump before an earlier in-flight request finishes must still
      // not reset backoff because its admission generation predates the refusal.
      const jumpGate = Promise.withResolvers<Response>()
      let jumpCalls = 0
      const jumpClient = makeClient('cli_quota_jump_0001', () => {
        jumpCalls += 1
        if (jumpCalls === 1) {
          return jumpGate.promise
        }
        return new Response(JSON.stringify({ code: 99991403, msg: 'monthly quota exceeded' }), {
          status: 429,
          headers: { 'content-type': 'application/json' }
        })
      })
      const admittedBeforeRefusal = jumpClient.patchCardMessage('om_jump_slow', {})
      await Promise.resolve()
      await expect(jumpClient.patchCardMessage('om_jump_refused', {})).rejects.toBeInstanceOf(
        LarkApiError
      )
      expect(jumpClient.quotaPause()).toBe(HOUR_MS)
      // Clock jumps past pausedUntil while the earlier request is still in flight.
      nowMs += HOUR_MS
      jumpGate.resolve(
        new Response(JSON.stringify({ code: 0, data: {} }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
      )
      await admittedBeforeRefusal
      await expect(jumpClient.patchCardMessage('om_jump_refused_2', {})).rejects.toBeInstanceOf(
        LarkApiError
      )
      expect(jumpClient.quotaPause()).toBe(2 * HOUR_MS)

      // A fresh request that starts and succeeds after a pause expires resets the backoff back to 1h.
      nowMs += 2 * HOUR_MS
      raceMode = 'ok'
      await raceClient.patchCardMessage('om_recovered', {})
      raceMode = 'quota'
      await expect(raceClient.patchCardMessage('om_refused_3', {})).rejects.toBeInstanceOf(
        LarkApiError
      )
      expect(raceClient.quotaPause()).toBe(HOUR_MS)

      // 4. Other 429 (99991400): keeps existing 3 in-request retries (1s, 2s, 4s) and no pause.
      const sleepsRl: number[] = []
      let rlHits = 0
      const rlClient = makeClient(
        'cli_rl_test_0001',
        () => {
          rlHits += 1
          return new Response(JSON.stringify({ code: 99991400, msg: 'rate limited' }), {
            status: 429,
            headers: { 'content-type': 'application/json' }
          })
        },
        sleepsRl
      )
      await expect(
        rlClient.sendMessage({
          receiveIdType: 'chat_id',
          receiveId: 'oc_rl_1',
          msgType: 'text',
          content: '{}'
        })
      ).rejects.toBeInstanceOf(LarkApiError)
      expect(rlHits).toBe(4)
      expect(sleepsRl).toEqual([1_000, 2_000, 4_000])
      expect(rlClient.quotaPause()).toBeNull()
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('passes card_msg_content_type only when requested on listMessages', async () => {
    const urls: string[] = []
    const server = await startMockServer((req, _body, res) => {
      if (req.url === '/open-apis/auth/v3/tenant_access_token/internal') {
        sendJson(res, 200, { code: 0, tenant_access_token: 'tok', expire: 7200 })
        return
      }
      urls.push(req.url ?? '')
      sendJson(res, 200, { code: 0, data: { items: [], has_more: false } })
    })
    closers.push(server.close)
    const client = new LarkRestClient({
      appId: 'cli_card_param',
      appSecret: 'sec',
      region: 'lark',
      baseUrl: server.baseUrl
    })
    await client.listMessages({ containerId: 'oc_1' })
    await client.listMessages({ containerId: 'oc_1', cardMsgContentType: 'user_card_content' })

    const parsed = urls.map((u) => new URL(u, 'http://localhost').searchParams)
    expect(parsed[0].get('card_msg_content_type')).toBeNull()
    expect(parsed[1].get('card_msg_content_type')).toBe('user_card_content')
  })
})
