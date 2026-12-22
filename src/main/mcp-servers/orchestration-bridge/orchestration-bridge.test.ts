import { chmodSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import type * as Os from 'node:os'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ADA_CHAT,
  CHAT,
  connect,
  createBridgeFixture,
  endpointOf,
  OTHER_CHAT,
  QUE_CHAT
} from './orchestration-bridge.test-fixture'

const home = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (importOriginal) => {
  const os = await importOriginal<typeof Os>()
  return { ...os, homedir: () => home.dir || os.homedir() }
})
vi.mock(
  '../../bots/bot-session-tabs',
  async () =>
    (await import('../../runtime/rpc/methods/orchestration/messaging/bot-recipient.test-fixture'))
      .botSessionTabsMock
)
vi.mock(
  '../../bots/bot-chat-session',
  async () =>
    (await import('../../runtime/rpc/methods/orchestration/messaging/bot-recipient.test-fixture'))
      .botChatSessionMock
)
vi.mock(
  '../../bots/bot-chat-mail-hold',
  async () =>
    (await import('../../runtime/rpc/methods/orchestration/messaging/bot-recipient.test-fixture'))
      .botChatMailHoldMock
)
vi.mock(
  '../../bots/bot-chat-status-line',
  async () =>
    (await import('../../runtime/rpc/methods/orchestration/messaging/bot-recipient.test-fixture'))
      .botChatStatusLineMock
)

let f: ReturnType<typeof createBridgeFixture>
beforeEach(() => {
  f = createBridgeFixture(home)
})
afterEach(async () => {
  vi.useRealTimers()
  await f.close()
  vi.restoreAllMocks()
  home.dir = ''
})

const message = (over: Record<string, unknown> = {}) => ({
  to: 'bot:Que',
  type: 'question',
  subject: 'Spawn point',
  body: 'Where should players spawn?',
  requestId: 'request-0001',
  ...over
})
const open = async () => await connect(endpointOf(await f.launch()))
const nextQuestion = async (count = 1) => {
  await vi.waitFor(() => expect(f.asked).toHaveLength(count))
  return f.asked[count - 1]!
}
const address = (sessionId: string) => `orca_session_id:${sessionId}`

describe('what the model may send', () => {
  it.each([
    ['a sender', { from: 'bot:Ada' }],
    ['a pane', { senderPaneKey: 'tab:1' }],
    ['files', { files: ['/etc/passwd'] }],
    ['a new chat', { chat: 'new' }],
    ['another server', { on: 'studio' }],
    ['a payload', { payload: '{}' }],
    ['a worker report', { type: 'worker_done' }],
    ['a group address', { to: '@group:all' }],
    ['a terminal address', { to: 'term_1' }],
    ['a subject of two lines', { subject: 'a\nb' }],
    ['a NUL in the body', { body: 'a\u0000b' }],
    ['text that reorders the dialog', { body: 'a\u202eb' }],
    ['a body over 16 KiB in UTF-8', { body: '漢'.repeat(6_000) }],
    ['no request id', { requestId: undefined }]
  ])('refuses %s without asking anyone', async (_what, over) => {
    const { call } = await open()
    expect((await call('orca_send_message', message(over))).text).toMatch(/^invalid_argument: /)
    expect(f.asked).toHaveLength(0)
    expect(f.rows()).toHaveLength(0)
  })
})

describe('who may call', () => {
  const raw = (url: string, headers: Record<string, string>, body = '{}') =>
    new Promise<number | undefined>((resolve, reject) => {
      const req = request(url, { method: 'POST', headers }, (res) => {
        res.resume()
        resolve(res.statusCode)
      })
      req.on('error', reject)
      req.end(body)
    })

  it('refuses a wrong token, a browser, another host name and an oversized request', async () => {
    const { url, token } = endpointOf(await f.launch())
    const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
    expect(await raw(url, { ...headers, authorization: `Bearer ${'A'.repeat(43)}` })).toBe(401)
    expect(await raw(url, { 'content-type': 'application/json' })).toBe(401)
    expect(await raw(url, { ...headers, origin: 'http://127.0.0.1' })).toBe(403)
    expect(await raw(url, { ...headers, host: 'localhost:80' })).toBe(403)
    expect(await raw(url, headers, ' '.repeat(33 * 1024))).toBe(413)
  })

  it('serves a standard MCP client, and forgets a deleted session', async () => {
    const { url, token } = endpointOf(await f.launch())
    const client = new Client({ name: 'test', version: '1' })
    const transport = new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { authorization: `Bearer ${token}` } }
    })
    await client.connect(transport)
    const { tools } = await client.listTools()
    expect(tools.map(({ name }) => name)).toEqual([
      'orca_list_bots',
      'orca_send_message',
      'orca_reply_message'
    ])
    await transport.terminateSession()
    await expect(client.listTools()).rejects.toThrow()
    await client.close()
  })

  it('stops an earlier launch, a closed session and a chat that is no longer live', async () => {
    const first = await open()
    f.setRecord(CHAT, { runtimeFence: 2 })
    expect((await first.call('orca_list_bots', {})).text).toMatch(/^session_not_live: /)
    const second = await open()
    expect((await first.call('orca_list_bots', {})).status).toBe(401)
    expect((await second.call('orca_list_bots', {})).isError).toBe(false)
    // The first launch's exit arrives late and leaves the second alone.
    f.bridge.revokeSession(CHAT, 1)
    expect((await second.call('orca_list_bots', {})).isError).toBe(false)
    f.setRecord(CHAT, { runtimeFence: 2, claimStatus: 'released', ownerProcess: null })
    expect((await second.call('orca_list_bots', {})).text).toMatch(/^session_not_live: /)
    f.bridge.revokeSession(CHAT, 2)
    expect((await second.call('orca_list_bots', {})).status).toBe(401)
  })

  it('ends every grant and open question when the owner switches it off', async () => {
    const { call } = await open()
    const sending = call('orca_send_message', message())
    const { signal, answer } = await nextQuestion()
    f.setPolicy(false)
    expect((await call('orca_list_bots', {})).status).toBe(401)
    expect(signal.aborted).toBe(true)
    answer('allowed')
    expect((await sending).isError).toBe(true)
    expect(f.rows()).toHaveLength(0)
    expect(endpointOf(await f.launch()).url).toBeUndefined()
  })
})

describe('the approval', () => {
  it('sends once per yes, from this chat, and asks again for the next message', async () => {
    const { call } = await open()
    const sending = call('orca_send_message', message())
    const first = await nextQuestion()
    expect(first.question.detail).toContain('Where should players spawn?')
    expect(f.rows()).toHaveLength(0)
    first.answer('allowed')
    expect((await sending).isError).toBe(false)
    expect(f.rows()).toMatchObject([
      { from_handle: address(CHAT), to_handle: address(QUE_CHAT), subject: 'Spawn point' }
    ])
    const again = call('orca_send_message', message({ requestId: 'request-0002', body: 'More' }))
    ;(await nextQuestion(2)).answer('cancelled')
    expect((await again).text).toMatch(/^approval_cancelled: /)
    expect(f.rows()).toHaveLength(1)
  })

  it('sends nothing after 120 seconds without an answer, even if a click follows', async () => {
    const { call } = await open()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const sending = call('orca_send_message', message())
    await vi.waitUntil(() => f.asked.length === 1)
    await vi.advanceTimersByTimeAsync(119_000)
    expect(f.asked[0]!.signal.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1_000)
    f.asked[0]!.answer('allowed')
    expect((await sending).text).toMatch(/^approval_timeout: /)
    expect(f.rows()).toHaveLength(0)
  })

  it('ignores a click that lands after the client went away', async () => {
    const { call } = await open()
    const client = new AbortController()
    const sending = call('orca_send_message', message(), client.signal).catch(() => 'gone')
    const { signal, answer } = await nextQuestion()
    client.abort()
    expect(await sending).toBe('gone')
    await vi.waitFor(() => expect(signal.aborted).toBe(true))
    answer('allowed')
    await vi.waitFor(() => expect(f.audit()).toContain('client_disconnected'))
    expect(f.rows()).toHaveLength(0)
  })

  it('checks the policy again after the yes', async () => {
    const { call } = await open()
    const sending = call('orca_send_message', message())
    const { answer } = await nextQuestion()
    f.setPolicy(true, [{ id: 'r', workspace: 'star-sengoku-roblox/*', allowBots: ['bot:Ada'] }])
    answer('allowed')
    expect((await sending).text).toMatch(/^not_allowed: /)
    expect(f.rows()).toHaveLength(0)
  })

  it('sends nothing it cannot log', async () => {
    const { call } = await open()
    await call('orca_list_bots', {})
    chmodSync(f.auditFile, 0o400)
    const sending = call('orca_send_message', message())
    ;(await nextQuestion()).answer('allowed')
    expect((await sending).text).toMatch(/^audit_unavailable: /)
    expect(f.rows()).toHaveLength(0)
  })
})

describe('request ids', () => {
  it('replays a repeated request without asking, and refuses its id for other text', async () => {
    const { call } = await open()
    const sending = call('orca_send_message', message())
    ;(await nextQuestion()).answer('allowed')
    const { messageId } = JSON.parse((await sending).text)
    const repeated = await call('orca_send_message', message())
    expect(JSON.parse(repeated.text).messageId).toBe(messageId)
    expect((await call('orca_send_message', message({ body: 'Other' }))).text).toMatch(
      /^request_id_conflict: /
    )
    expect(f.asked).toHaveLength(1)
    expect(f.rows()).toHaveLength(1)
  })
})

describe('which bots and messages', () => {
  it('lists and reaches only the bots the workspace rule names', async () => {
    const { call } = await open()
    expect(JSON.parse((await call('orca_list_bots', {})).text)).toEqual({
      bots: [{ name: 'Que', address: 'bot:Que', purpose: 'Que work' }]
    })
    for (const to of ['bot:Ada', 'bot:Sage', 'bot:Nobody', 'bot:ranger']) {
      expect((await call('orca_send_message', message({ to }))).text).toBe(
        'not_allowed: This workspace may not message that bot.'
      )
    }
    expect(f.asked).toHaveLength(0)
  })

  it('replies only to mail an allowed bot sent to this chat', async () => {
    const mailTo = (from: string, to: string) =>
      f.db.insertMessage({ from: address(from), to: address(to), subject: 's', body: 'b' }).id
    const { call } = await open()
    const reply = (messageId: string, requestId: string) =>
      call('orca_reply_message', { messageId, body: 'Thanks', requestId })
    const refused = 'message_not_available: This chat has no such message.'
    expect((await reply(mailTo(QUE_CHAT, OTHER_CHAT), 'reply-0001')).text).toBe(refused)
    expect((await reply(mailTo(OTHER_CHAT, CHAT), 'reply-0002')).text).toBe(refused)
    expect((await reply(mailTo(ADA_CHAT, CHAT), 'reply-0003')).text).toMatch(/^not_allowed: /)
    expect(f.asked).toHaveLength(0)
    const before = f.rows().length
    const sending = reply(mailTo(QUE_CHAT, CHAT), 'reply-0004')
    ;(await nextQuestion()).answer('allowed')
    expect((await sending).isError).toBe(false)
    expect(f.rows()).toHaveLength(before + 2)
    expect(f.rows().at(-1)).toMatchObject({
      from_handle: address(CHAT),
      to_handle: address(QUE_CHAT),
      body: 'Thanks'
    })
  })

  it('refuses a thread this chat is not part of', async () => {
    const { id } = f.db.insertMessage({
      from: address(QUE_CHAT),
      to: address(OTHER_CHAT),
      subject: 's',
      body: 'b'
    })
    const { call } = await open()
    expect((await call('orca_send_message', message({ threadId: id }))).text).toMatch(
      /^message_not_available: /
    )
  })
})

describe('the launch', () => {
  it('keeps the token to the thread config, away from env, the config file and the log', async () => {
    const before = readFileSync(f.configFile, 'utf8')
    const launched = await f.launch()
    const { token, url } = endpointOf(launched)
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(launched.launch.appBoundGrants).toBe(true)
    expect(JSON.stringify([launched.env, launched.commandEnv, launched.launch.args])).not.toContain(
      token
    )
    expect(launched.env.NO_PROXY).toContain('127.0.0.1')
    const { call } = await connect({ token, url })
    const sending = call('orca_send_message', message())
    ;(await nextQuestion()).answer('allowed')
    await sending
    expect(readFileSync(f.configFile, 'utf8')).toBe(before)
    const log = f.audit()
    expect(log).toContain('"outcome":"completed"')
    for (const secret of [token, 'Spawn point', 'Where should players spawn?']) {
      expect(log).not.toContain(secret)
    }
    expect(statSync(f.auditFile).mode & 0o777).toBe(0o600)
  })

  it('leaves out read-only chats, other workspaces and workers', async () => {
    const url = async (options: Parameters<typeof f.launch>[0]) =>
      endpointOf(await f.launch(options)).url
    expect(await url({ readOnly: 'look-around' })).toBeUndefined()
    expect(await url({ cwd: f.otherWorkspace })).toBeUndefined()
    const run = f.db.createRun({
      objective: 'r',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: 'tab:1'
    })
    f.db.createDispatchContext({
      taskId: f.db.createTask({ runId: run.id, spec: 't' }).id,
      assigneeHandle: address(CHAT),
      creator: { kind: 'system' },
      maxDepth: 1
    })
    expect(await url({})).toBeUndefined()
    expect(await url({ sessionId: OTHER_CHAT })).toMatch(/^http:\/\/127\.0\.0\.1:\d+\//)
  })

  it("leaves the person's own server of the same name alone", async () => {
    writeFileSync(f.configFile, '[mcp_servers.orca_orchestration]\ncommand = "mine"\n')
    expect((await f.launch()).launch.threadConfig).toBeUndefined()
  })
})
