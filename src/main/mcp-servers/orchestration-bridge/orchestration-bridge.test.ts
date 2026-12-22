import {
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { request } from 'node:http'
import type * as Os from 'node:os'
import { dirname, join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionMcpTools } from '../session-mcp-tools'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type * as AuditLog from './orchestration-bridge-audit'
import { dispatchApproved } from './orchestration-bridge-dispatch'
import { sendOnceQuestion } from './orchestration-bridge-question'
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

// Runs right after a real line reaches the log, as a change made during the write would.
const logged = vi.hoisted((): { run: () => void | Promise<void> } => ({ run: () => {} }))
vi.mock('./orchestration-bridge-audit', async (importOriginal) => {
  const audit = await importOriginal<typeof AuditLog>()
  return {
    ...audit,
    orchestrationBridgeAuditLog: (file: string): AuditLog.OrchestrationBridgeAudit => {
      const write = audit.orchestrationBridgeAuditLog(file)
      return async (event) => {
        await write(event)
        await logged.run()
      }
    }
  }
})

let f: ReturnType<typeof createBridgeFixture>
beforeEach(() => {
  f = createBridgeFixture(home)
})
afterEach(async () => {
  vi.useRealTimers()
  logged.run = () => {}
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
const outcomes = () =>
  f
    .audit()
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line).outcome)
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
    ['a body longer than the dialog shows', { body: 'a'.repeat(801) }],
    [
      'more characters than the limit in few enough lines',
      { body: `${'a'.repeat(40)}\n`.repeat(20).trim() }
    ],
    ['a body of more lines than the dialog shows', { body: 'a\n'.repeat(20) }],
    ['a wide body that wraps past the dialog', { body: '漢'.repeat(401) }],
    ['instructions in invisible tags', { body: 'Hi\u{E0049}\u{E0067}' }],
    ['zero-width characters in the subject', { subject: 'Sp\u200bawn' }],
    ['a right-to-left mark', { body: 'שלום\u200f' }],
    ['words that wrap past the dialog', { body: `${'a'.repeat(21)} `.repeat(21) }],
    ['very wide characters', { body: '\u{1242b}'.repeat(100) }],
    ['accents piled up over the lines above', { body: `x${'\u033f\u030f\u030b\u0308'.repeat(4)}` }],
    ['one mark repeated', { body: 'ก่่' }],
    ['more marks than a script stacks', { subject: 'กิ่้๊๋์' }],
    ['a pile parted by joiners', { body: `\u0628${'\u0610\u200c'.repeat(9)}` }],
    ['wide Burmese letters', { body: '\u102a'.repeat(100) }],
    ['hieroglyphs', { body: '\u{130cf}'.repeat(100) }],
    ['letters struck out', { body: 'd\u0336e\u0336l' }],
    ['a ring around a letter', { body: 'a\u20dd' }],
    ['a keycap ring on a letter', { body: 'a\u20e3' }],
    ['selectors riding on Chinese text', { body: '你\u{E0121}好\u{E0122}' }],
    ['a selector on an ideograph', { body: '你\uFE00' }],
    ['object replacements in the body', { body: 'Build is green.\ufffc' }],
    ['object replacements in the subject', { subject: 'Spawn\ufffc' }],
    ['private-use characters', { body: 'Build is green.\uf871' }],
    ['unassigned characters', { subject: 'Spawn\u0378' }],
    ['a style selector on a digit', { body: 'Wave 1\ufe0e' }],
    ['Egyptian format controls', { body: 'a\u{13430}b' }],
    ['a subject the dialog would tidy', { subject: 'Spawn  point' }],
    ['blank braille', { body: 'a\u2800b' }],
    ['no request id', { requestId: undefined }]
  ])('refuses %s without asking anyone', async (_what, over) => {
    const { call } = await open()
    expect((await call('orca_send_message', message(over))).text).toMatch(/^invalid_argument: /)
    expect(f.asked).toHaveLength(0)
    expect(f.rows()).toHaveLength(0)
  })
})

it.each([
  ['longest', `${'a'.repeat(797)}end`],
  ['emoji-bearing', `${'a'.repeat(390)}👩‍💻${'b'.repeat(398)}END`],
  ['tallest', `${'a\n'.repeat(19)}END`]
])('shows the person every character of the %s body it accepts', async (_what, body) => {
  const { call } = await open()
  const sending = call('orca_send_message', message({ body }))
  const { question, answer } = await nextQuestion()
  expect(question.detail.endsWith(`\n\n${body}`)).toBe(true)
  answer('cancelled')
  await sending
})

it('refuses a message whose subject and body together outgrow the dialog', async () => {
  const { call } = await open()
  const long = message({ subject: 'W'.repeat(200), body: 'a\n'.repeat(19) })
  expect((await call('orca_send_message', long)).text).toMatch(/^invalid_argument: body: too long/)
  expect(f.asked).toHaveLength(0)
})

it('fills the dialog to its last row and no further', () => {
  const ask = (subject: string) =>
    sendOnceQuestion(
      { workspacePath: '/w' },
      { bot: { name: 'Que' } },
      { type: 'question', subject, body: `${'a\n'.repeat(19)}a` }
    )
  expect(ask('W'.repeat(100)).message).toBe('Send this message to Que once?')
  expect(() => ask('W'.repeat(101))).toThrow('too long to show in full')
})

it("drops marks that would cover the dialog from another agent's subject", () => {
  const { detail } = sendOnceQuestion(
    { workspacePath: '/w' },
    { bot: { name: 'Que' } },
    { type: 'reply', subject: `Re${'\u033f\u030f\u030b'.repeat(9)}: hi`, body: 'Yes' }
  )
  expect(detail).toContain('Subject: Re: hi\n')
})

it('keeps the other vowel signs when it drops a covering mark from a subject', () => {
  const { detail } = sendOnceQuestion(
    { workspacePath: '/w' },
    { bot: { name: 'Que' } },
    { type: 'reply', subject: 'Re: नमस्ते x\u0336', body: 'Yes' }
  )
  expect(detail).toContain('Subject: Re: नमस्ते x\n')
})

it.each(['Prêt\u00a0!', 'Prêt\u202f?', '請問\u3000多謝'])(
  'takes the subject %s',
  async (subject) => {
    const { call } = await open()
    const sending = call('orca_send_message', message({ subject }))
    ;(await nextQuestion()).answer('allowed')
    expect((await sending).isError).toBe(false)
    expect(f.rows()).toMatchObject([{ subject }])
  }
)

it.each([
  ['Chinese', '請問玩家應該喺邊度出生？\u3000多謝！'],
  ['emoji', '👩‍💻 ❤️ 🇭🇰 1️⃣'],
  ['Persian', 'می\u200cخواهم'],
  ['French spacing', 'Prêt\u202f!'],
  ['Vietnamese in separate accents', 'Vie\u0323\u0302t Nam'],
  ['Thai', 'ที่นี่ น้ำ กี๋'],
  ['Hindi', 'क्षत्रिय र्त्स्न्यां'],
  ['Burmese', 'မြွှေး'],
  ['Hebrew with vowels', 'בְּרֵאשִׁ֖ית'],
  ['a decomposed ≠ sign', 'a =\u0338 b'],
  ['Windows line ends', 'a\r\nb']
])('takes ordinary %s text', async (_what, body) => {
  const { call } = await open()
  const sending = call('orca_send_message', message({ body }))
  ;(await nextQuestion()).answer('allowed')
  expect((await sending).isError).toBe(false)
  expect(f.rows()).toMatchObject([{ body }])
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

// The watcher polls the file once a second, slower than that on a busy machine.
it('closes an open question when the policy file is switched off, with no further call', async () => {
  const { call } = await open()
  const sending = call('orca_send_message', message()).catch(() => null)
  const { signal } = await nextQuestion()
  f.setPolicy(false)
  await vi.waitFor(() => expect(signal.aborted).toBe(true), { timeout: 8_000 })
  await sending
  expect(f.rows()).toHaveLength(0)
}, 15_000)

it('drops a workspace whose folder now leads somewhere else', async () => {
  const { call } = await open()
  const beta = join(dirname(f.workspace), 'beta')
  mkdirSync(beta)
  renameSync(f.workspace, `${f.workspace}-old`)
  symlinkSync(beta, f.workspace)
  expect(JSON.parse((await call('orca_list_bots', {})).text)).toEqual({ bots: [] })
  expect((await call('orca_send_message', message())).text).toMatch(/^not_allowed: /)
})

describe('the approval', () => {
  it('holds one question per chat, and stops asking after three unapproved in a row', async () => {
    const { call } = await open()
    for (const turn of [1, 2, 3]) {
      const sending = call('orca_send_message', message({ requestId: `request-000${turn}` }))
      const { answer } = await nextQuestion(turn)
      if (turn === 1) {
        const second = await call('orca_send_message', message({ requestId: 'request-1000' }))
        expect(second.text).toMatch(/^approval_pending: /)
      }
      answer('cancelled')
      expect((await sending).text).toMatch(/^approval_cancelled: /)
    }
    expect((await call('orca_send_message', message({ requestId: 'request-0004' }))).text).toMatch(
      /^approval_cooling_down: /
    )
    expect(f.asked).toHaveLength(3)
    expect(f.rows()).toHaveLength(0)
  })

  it('says nothing was sent when storing fails after the yes', async () => {
    const { call } = await open()
    vi.spyOn(f.db, 'insertMessage').mockImplementation(() => {
      throw new Error('disk full')
    })
    const sending = call('orca_send_message', message())
    ;(await nextQuestion()).answer('allowed')
    expect((await sending).text).toMatch(/^send_failed: /)
    expect(f.rows()).toHaveLength(0)
    expect(outcomes()).toEqual(['authorized', 'refused'])
  })

  it('says the bot may have it when Orca fails after storing the message', async () => {
    const { call } = await open()
    vi.spyOn(f.runtime, 'notifyMessageArrived').mockImplementation(() => {
      throw new Error('no waiter')
    })
    const sending = call('orca_send_message', message())
    ;(await nextQuestion()).answer('allowed')
    expect((await sending).text).toMatch(/^outcome_unknown: /)
    expect(f.rows()).toHaveLength(1)
    expect(outcomes()).toEqual(['authorized', 'unknown'])
  })

  it('says the outcome is unknown when Orca stopped during an earlier try', async () => {
    const { call } = await open()
    const begin = f.db.beginMutationReceipt.bind(f.db)
    // The row a run of Orca that died mid-send leaves behind.
    vi.spyOn(f.db, 'beginMutationReceipt').mockImplementation((...args) => {
      begin(...args)
      return begin(...args)
    })
    expect((await call('orca_send_message', message())).text).toMatch(/^outcome_unknown: /)
    expect(f.asked).toHaveLength(0)
    expect(outcomes()).toEqual(['unknown'])
  })

  it('logs a request the bot already had as a duplicate', async () => {
    const { call } = await open()
    vi.spyOn(f.db, 'botRequestBlocked').mockReturnValue({
      kind: 'duplicate',
      messageId: 'msg_earlier'
    })
    const sending = call('orca_send_message', message())
    ;(await nextQuestion()).answer('allowed')
    expect(JSON.parse((await sending).text)).toMatchObject({ duplicate: true })
    expect(outcomes()).toEqual(['authorized', 'duplicate'])
  })

  it('returns the receipt of a sent message after its bot is paused', async () => {
    const { call } = await open()
    const sending = call('orca_send_message', message())
    ;(await nextQuestion()).answer('allowed')
    const { messageId } = JSON.parse((await sending).text)
    vi.spyOn(f.runtime.bots, 'list').mockReturnValue(
      f.runtime.bots.list().map((bot) => ({ ...bot, paused: true }))
    )
    expect(JSON.parse((await call('orca_send_message', message())).text).messageId).toBe(messageId)
  })

  it('never tells a retry that joined a stored send that nothing was sent', async () => {
    const { call } = await open()
    vi.spyOn(f.runtime, 'notifyMessageArrived').mockImplementation(() => {
      throw new Error('no waiter')
    })
    const begin = vi.spyOn(f.db, 'beginMutationReceipt')
    const sending = call('orca_send_message', message())
    const { answer } = await nextQuestion()
    const joined = call('orca_send_message', message())
    await vi.waitFor(() => expect(begin).toHaveBeenCalledTimes(2))
    answer('allowed')
    expect((await sending).text).toMatch(/^outcome_unknown: /)
    expect((await joined).text).toMatch(/^outcome_unknown: /)
    expect(f.asked).toHaveLength(1)
    expect(f.rows()).toHaveLength(1)
  })

  it('refuses a paused bot without asking anyone', async () => {
    const { call } = await open()
    vi.spyOn(f.runtime.bots, 'list').mockReturnValue(
      f.runtime.bots.list().map((bot) => ({ ...bot, paused: true }))
    )
    expect((await call('orca_send_message', message())).text).toBe(
      'not_allowed: That bot is paused, so it takes no messages now.'
    )
    expect(f.asked).toHaveLength(0)
  })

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

  it('sends nothing for a client that goes away while the approval is logged', async () => {
    const { call } = await open()
    const client = new AbortController()
    // The abort reaches the bridge as a closed connection, so the log write waits for that.
    logged.run = async () => {
      client.abort()
      await vi.waitFor(() => expect(f.asked[0]!.signal.aborted).toBe(true))
    }
    const sending = call('orca_send_message', message(), client.signal).catch(() => 'gone')
    ;(await nextQuestion()).answer('allowed')
    expect(await sending).toBe('gone')
    await vi.waitFor(() => expect(outcomes()).toEqual(['authorized', 'refused']))
    expect(f.audit()).toContain('client_disconnected')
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

  it('refuses a bot paused while the approval was being logged', async () => {
    const { call } = await open()
    const bots = f.runtime.bots.list()
    vi.spyOn(f.runtime.bots, 'list').mockImplementation(() =>
      bots.map((bot) => ({ ...bot, paused: f.audit().includes('authorized') }))
    )
    const sending = call('orca_send_message', message())
    ;(await nextQuestion()).answer('allowed')
    expect((await sending).text).toMatch(/^not_allowed: That bot is paused/)
    expect(f.rows()).toHaveLength(0)
    expect(outcomes()).toEqual(['authorized', 'refused'])
  })

  it('sends nothing for a chat replaced while the approval was being logged', async () => {
    const { call } = await open()
    const { store } = getStructuredAgentSessionHost()!.deps
    const read = store.getRecord.bind(store)
    let replaced = false
    vi.spyOn(store, 'getRecord').mockImplementation((id) => {
      if (!replaced && f.audit().includes('authorized')) {
        replaced = true
        f.setRecord(CHAT, { runtimeFence: 2 })
      }
      return read(id)
    })
    const sending = call('orca_send_message', message())
    ;(await nextQuestion()).answer('allowed')
    expect((await sending).text).toMatch(/^session_not_live: /)
    expect(f.rows()).toHaveLength(0)
    expect(outcomes()).toEqual(['authorized', 'refused'])
  })

  it.each([
    ['switched off', () => f.setPolicy(false)],
    ['narrowed', () => f.setPolicy(true, [])]
  ])('sends nothing when the policy is %s while the approval is logged', async (_what, change) => {
    const { call } = await open()
    logged.run = change
    const sending = call('orca_send_message', message())
    ;(await nextQuestion()).answer('allowed')
    expect((await sending).text).toMatch(/^(not_allowed|session_not_live): /)
    expect(f.rows()).toHaveLength(0)
    expect(outcomes()).toEqual(['authorized', 'refused'])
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
    expect(outcomes()).toEqual(['authorized', 'completed', 'replayed', 'refused'])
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

  it("keeps a bot's subject to one line of the dialog", async () => {
    const { id } = f.db.insertMessage({
      from: address(QUE_CHAT),
      to: address(CHAT),
      subject: 'Hi\n\nOK, thanks\n(end of message)\u202e\u{E0041}',
      body: 'b'
    })
    const { call } = await open()
    const replying = call('orca_reply_message', {
      messageId: id,
      body: 'Real body',
      requestId: 'reply-0001'
    })
    const { question, answer } = await nextQuestion()
    expect(question.detail.split('\n').slice(3)).toEqual([
      'Subject: Hi OK, thanks (end of message)',
      '',
      'Real body'
    ])
    answer('cancelled')
    expect((await replying).text).toMatch(/^approval_cancelled: /)
    expect(f.rows()).toHaveLength(1)
  })

  it('refuses a thread a paired computer owns, even one this chat has mail in', async () => {
    const { id } = f.db.insertMessage({
      from: address(QUE_CHAT),
      to: address(CHAT),
      subject: 's',
      body: 'b'
    })
    f.db.db
      .prepare(
        `INSERT INTO remote_run_links (conversation_id, run_id, environment_id, peer_fingerprint, home_fingerprint, state)
         VALUES ('c1', 'run_1', 'env', 'peer', 'home', 'open')`
      )
      .run()
    f.db.db
      .prepare(
        `INSERT INTO remote_owned_questions (message_id, conversation_id, run_id, environment_id, dispatch_id)
         VALUES (?, 'c1', 'run_1', 'env', 'ctx_1')`
      )
      .run(id)
    const { call } = await open()
    expect((await call('orca_send_message', message({ threadId: id }))).text).toMatch(
      /^message_not_available: /
    )
    // The runtime itself also refuses to forward a call whose approval could only run here.
    const approve = vi.fn(async () => {})
    await expect(
      dispatchApproved(
        f.runtime,
        {
          id: 'g',
          sessionId: CHAT,
          workspacePath: f.workspace,
          launchFence: 1,
          createdAt: 0,
          revoked: false,
          signal: new AbortController().signal
        },
        {
          operation: 'send',
          requestId: 'request-0009',
          params: { to: 'bot:docs', type: 'question', subject: 's', body: 'b', threadId: id },
          approve,
          signal: new AbortController().signal
        }
      )
    ).rejects.toThrow('server_mail_unsupported')
    expect(approve).not.toHaveBeenCalled()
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

  it('leaves out read-only chats, other workspaces, workers and bots', async () => {
    const url = async (options: Parameters<typeof f.launch>[0]) =>
      endpointOf(await f.launch(options)).url
    expect(await url({ readOnly: 'look-around' })).toBeUndefined()
    expect(await url({ cwd: f.otherWorkspace })).toBeUndefined()
    expect(await url({ sessionId: QUE_CHAT })).toBeUndefined()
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
    writeFileSync(f.configFile, '')
    f.setPolicy(false)
    const own = SessionMcpTools.none.withAppBoundServer({
      name: 'orca_orchestration',
      url: 'http://127.0.0.1:1/mine',
      transport: 'http',
      headers: {}
    })
    const { threadConfig } = (await f.launch({ toolServers: own })).launch
    expect(threadConfig).toHaveProperty(['mcp_servers.orca_orchestration.url'])
    expect(threadConfig).not.toHaveProperty(['mcp_servers.orca_orchestration.tool_timeout_sec'])
  })
})
