import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { larkAppKey, type LarkRegion } from '#shared/connector-bot-lark-contract'
import { pollLarkQrSession, saveAndConnectLarkApp, startLarkQrSession } from './lark-setup-service'

const wire = vi.hoisted(() => {
  const asked: string[] = []
  const polls: [number, object][] = []
  return { asked, redirects: new Set<unknown>(), begun: '', polls, pollMs: 0 }
})
vi.mock('../network/main-session-fetch', () => ({
  mainSessionFetch: async (address: string, init: RequestInit) => {
    const { host, pathname } = new URL(address)
    wire.redirects.add(init.redirect)
    if (pathname !== '/oauth/v1/app/registration') {
      wire.asked.push(
        `${host}${String(init.body).includes('app-secret') ? ' gets the secret' : ''}`
      )
      return Response.json({ code: 10014, msg: 'refused by the test' })
    }
    const action = new URLSearchParams(String(init.body)).get('action')
    wire.asked.push(`${host} ${action}`)
    if (action !== 'poll') {
      return Response.json({ device_code: 'device-1', verification_uri_complete: wire.begun })
    }
    vi.setSystemTime(Date.now() + wire.pollMs)
    const [status, body] = wire.polls.shift()!
    return Response.json(body, { status })
  }
}))

const LOGIN = { client_id: 'cli_0123456789abcdef', client_secret: 'app-secret' }
const IS_ON = (tenant_brand: string) => ({ user_info: { open_id: 'ou_1', tenant_brand } })
const PENDING = { error: 'authorization_pending' }

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  wire.pollMs = 0
  wire.asked.length = 0
  wire.redirects.clear()
  wire.begun = 'https://open.feishu.cn/page/launcher?user_code=ABCD-1234'
})

afterEach(() => vi.useRealTimers())

it("sends the secret of a company's own server only there", async () => {
  const result = await saveAndConnectLarkApp(null, async () => {}, {
    appId: larkAppKey(LOGIN.client_id, 'open.feishu.example.com'),
    appSecret: LOGIN.client_secret,
    botId: 'bot-1',
    region: 'feishu'
  })
  expect(result).toEqual({ status: 'auth_error', error: 'invalid_credentials' })
  expect(wire.asked).toEqual(['open.feishu.example.com gets the secret'])
  expect(wire.redirects).toEqual(new Set(['error']))
})

/** What Orca asks and what the window hears, from the first look after the scan on. */
async function scan(region: LarkRegion, polls: [number, object][]) {
  wire.polls = [...polls]
  const started = await startLarkQrSession({ id: 'bot-1', name: 'Scout' }, region)
  if (!started.ok) {
    throw new Error(started.error)
  }
  const begun = wire.asked.splice(0)
  const { sessionId, verificationUriComplete: page } = started.value
  const heard: unknown[] = []
  // Each look takes one answer or two.
  for (let looks = 0; wire.polls.length > 0 && looks < polls.length; looks += 1) {
    const polled = await pollLarkQrSession(null, async () => {}, sessionId)
    heard.push(polled.ok ? polled.value.status : polled.error)
  }
  return { page: new URL(page), begun, asked: wire.asked, heard }
}

// Lark's page calls a code from Lark's own server expired, so nobody on Lark could connect.
it.each([
  ['lark', 'https://open.larksuite.com'],
  ['feishu', 'https://open.feishu.cn']
] as const)('takes every code from Feishu, and opens the page of %s', async (region, origin) => {
  const { page, begun } = await scan(region, [])
  expect(begun).toEqual(['accounts.feishu.cn init', 'accounts.feishu.cn begin'])
  expect([page.origin, page.pathname]).toEqual([origin, '/page/launcher'])
  expect(page.searchParams.get('user_code')).toBe('ABCD-1234')
  expect([...wire.redirects]).toEqual(['error'])
})

it("takes no other server from the answer than Lark's own", async () => {
  wire.begun = 'http://user@elsewhere.example:8080//elsewhere.example/page?user_code=ABCD-1234'
  expect((await scan('lark', [])).page.origin).toBe('https://open.larksuite.com')
})

it('sends the app secret only to the server of the side that the person is on', async () => {
  const lark = 'accounts.larksuite.com poll'
  const feishu = 'accounts.feishu.cn poll'
  const toLark = 'open.larksuite.com gets the secret'
  const wrong = { client_id: LOGIN.client_id, client_secret: 'not-this-one' }
  const runs: [LarkRegion, [number, object][], string[]][] = [
    // Lark is asked at once, and what came with the switch is dropped.
    [
      'lark',
      [
        [200, IS_ON('lark')],
        [200, { ...LOGIN, ...IS_ON('lark') }]
      ],
      [feishu, lark, toLark]
    ],
    [
      'lark',
      [
        [200, { ...wrong, ...IS_ON('lark') }],
        [200, LOGIN]
      ],
      [feishu, lark, toLark]
    ],
    [
      'feishu',
      [
        [400, { ...PENDING, ...IS_ON('lark') }],
        [200, LOGIN]
      ],
      [feishu, lark, toLark]
    ],
    ['feishu', [[200, LOGIN]], [feishu, 'open.feishu.cn gets the secret']],
    ['lark', [[200, { ...LOGIN, ...IS_ON('feishu') }]], [feishu, 'open.feishu.cn gets the secret']],
    // Nobody knows whose login it is.
    ['lark', [[200, LOGIN]], [feishu]],
    [
      'lark',
      [
        [200, IS_ON('lark')],
        [200, { ...LOGIN, ...IS_ON('feishu') }]
      ],
      [feishu, lark]
    ],
    // An App ID can't name a server.
    ['feishu', [[200, { ...LOGIN, client_id: `${LOGIN.client_id}@elsewhere.example` }]], [feishu]],
    // Not a login, though it looks like one.
    ['feishu', [[500, LOGIN]], [feishu]],
    ['feishu', [[200, { ...LOGIN, code: 10014 }]], [feishu]],
    // Nor is it a word about whose side somebody is on.
    [
      'lark',
      [
        [500, IS_ON('lark')],
        [200, LOGIN]
      ],
      [feishu]
    ],
    [
      'lark',
      [
        [200, { ...IS_ON('lark'), code: 10014 }],
        [200, LOGIN]
      ],
      [feishu]
    ],
    ['feishu', [[200, { ...LOGIN, error: 'server_error' }]], [feishu]],
    ['feishu', [[200, { ...LOGIN, ...IS_ON('lark'), error: 'server_error' }]], [feishu]]
  ]
  for (const [region, polls, asked] of runs) {
    wire.asked.length = 0
    const said = JSON.stringify(polls)
    expect((await scan(region, polls)).asked, said).toEqual(asked)
  }
})

it('goes on with Lark when Lark does not have the login yet', async () => {
  const { asked, heard } = await scan('feishu', [
    [400, PENDING],
    [200, IS_ON('lark')],
    [400, PENDING],
    [200, {}],
    [200, LOGIN]
  ])
  expect(heard).toEqual(['pending', 'domain_switched', 'pending', 'error'])
  expect(asked.slice(0, 5)).toEqual([
    'accounts.feishu.cn poll',
    'accounts.feishu.cn poll',
    'accounts.larksuite.com poll',
    'accounts.larksuite.com poll',
    'accounts.larksuite.com poll'
  ])
})

it('waits longer when Lark asks for it in its first answer', async () => {
  wire.polls = [
    [200, IS_ON('lark')],
    [400, { error: 'slow_down' }]
  ]
  const started = await startLarkQrSession({ id: 'bot-1', name: 'Scout' }, 'lark')
  const sessionId = started.ok ? started.value.sessionId : ''
  expect(await pollLarkQrSession(null, async () => {}, sessionId)).toEqual({
    ok: true,
    value: { status: 'domain_switched', region: 'lark', nextIntervalSec: 10 }
  })
})

// The window offers a new code by then, and a second scan would make a second app.
it('takes no login that arrives after the code ran out', async () => {
  wire.pollMs = 600_000
  const { asked, heard } = await scan('feishu', [[200, LOGIN]])
  expect(heard).toEqual(['expired'])
  expect(asked).toEqual(['accounts.feishu.cn poll'])
})
