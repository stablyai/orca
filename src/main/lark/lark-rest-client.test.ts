import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { LarkRestClient } from './lark-rest-client'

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

  it('distinguishes missing vs pending vs active im:message.group_msg without masking unrelated permission errors', async () => {
    const server = new FakeLarkServer()
    await server.start()
    closers.push(() => server.close())

    const appId = 'cli_a1b2c3d4e5f60099'
    const base = { appId, appSecret: 'sec_probe', botOpenId: 'ou_probe', botName: 'Probe' }
    const sampleChat = [{ chatId: 'oc_probe_1', name: 'Probe', members: [] }]
    const client = new LarkRestClient({
      appId,
      appSecret: 'sec_probe',
      region: 'feishu',
      baseUrl: server.baseUrl,
      sleep: async () => {}
    })

    // im:message alone does NOT satisfy im:message.group_msg.
    server.registerApp({ ...base, scopes: [{ scope_name: 'im:message', grant_status: 1 }] })
    expect(await client.probeAccess()).toMatchObject({
      status: 'connected',
      groupMsgStatus: 'missing'
    })

    // Pending optional im:message.group_msg does NOT block @mention-only setup when no chat is sampled.
    server.registerApp({
      ...base,
      scopes: [{ scope_name: 'im:message.group_msg', grant_status: 2 }]
    })
    expect(await client.probeAccess()).toMatchObject({
      status: 'connected',
      groupMsgStatus: 'pending_admin'
    })

    // Granted scope with no chats stays unknown (base contract); once a chat reads cleanly, becomes active.
    server.registerApp({
      ...base,
      scopes: [{ scope_name: 'im:message.group_msg', grant_status: 1 }]
    })
    expect(await client.probeAccess()).toMatchObject({
      status: 'connected',
      groupMsgStatus: 'unknown'
    })
    server.registerApp({
      ...base,
      chats: sampleChat,
      scopes: [{ scope_name: 'im:message.group_msg', grant_status: 1 }]
    })
    expect(await client.probeAccess()).toMatchObject({
      status: 'connected',
      groupMsgStatus: 'active'
    })

    // Unclassified non-permission errors keep status='connected' without falsely reporting 'active'.
    server.registerApp({
      ...base,
      scopes: [{ scope_name: 'im:message.group_msg', grant_status: 1 }],
      listChatsError: { httpStatus: 500, code: 99991400, msg: 'temporary server error' }
    })
    expect(await client.probeAccess()).toMatchObject({
      status: 'connected',
      groupMsgStatus: 'unknown'
    })
    server.registerApp({
      ...base,
      chats: sampleChat,
      scopes: [{ scope_name: 'im:message.group_msg', grant_status: 1 }],
      listMessagesError: { httpStatus: 500, code: 99991400, msg: 'temporary server error' }
    })
    expect(await client.probeAccess()).toMatchObject({
      status: 'connected',
      groupMsgStatus: 'unknown'
    })
    server.registerApp({
      ...base,
      scopes: [{ scope_name: 'im:message:send_as_bot', grant_status: 1 }],
      listChatsError: { httpStatus: 500, code: 99991400, msg: 'temporary server error' }
    })
    expect(await client.probeAccess()).toMatchObject({
      status: 'connected',
      groupMsgStatus: 'missing'
    })

    // Unrelated listChats permission failure (e.g. im:chat:readonly) stays pending_admin even if group_msg is missing.
    server.registerApp({
      ...base,
      scopes: [{ scope_name: 'im:message:send_as_bot', grant_status: 1 }],
      listChatsError: { httpStatus: 403, code: 99991672, msg: 'missing im:chat:readonly' }
    })
    expect(await client.probeAccess()).toMatchObject({
      status: 'pending_admin',
      groupMsgStatus: 'pending_admin'
    })

    // Unrelated listMessages scope refusal also stays pending_admin, while im:message.group_msg refusal reports connected + missing.
    server.registerApp({
      ...base,
      chats: sampleChat,
      scopes: [{ scope_name: 'im:message:send_as_bot', grant_status: 1 }],
      listMessagesError: { httpStatus: 403, code: 99991672, msg: 'missing im:message:readonly' }
    })
    expect(await client.probeAccess()).toMatchObject({
      status: 'pending_admin',
      groupMsgStatus: 'pending_admin'
    })
    server.registerApp({
      ...base,
      chats: sampleChat,
      groupMsgMissing: true,
      scopes: [{ scope_name: 'im:message:send_as_bot', grant_status: 1 }]
    })
    expect(await client.probeAccess()).toMatchObject({
      status: 'connected',
      groupMsgStatus: 'missing'
    })
  })
})
