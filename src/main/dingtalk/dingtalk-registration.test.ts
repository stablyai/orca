import { afterEach, expect, it, vi } from 'vitest'
import { DingTalkHttp } from './dingtalk-http'
import { DingTalkRegistrationService } from './dingtalk-registration'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

it.each([
  { states: ['WAITING', ' SCANNED '], user: 'scanner', expected: 'scanner' },
  {
    states: ['CREATED', 'SCANNED', 'SELECTING', 'PUBLISHING', ' approving ', 'APPROVING'],
    user: 'admin',
    expected: 'admin'
  },
  {
    states: ['pending', 'CREATING', 'processing', 'CONFIRMING'],
    user: undefined,
    expected: 'legacy'
  }
])(
  'keeps a single device session through $states until approval',
  async ({ states, user, expected }) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const exchange = [
      { nonce: 'fixture-nonce' },
      {
        device_code: 'fixture-device',
        verification_uri_complete: 'https://scan.dingtalk.com/demo'
      },
      ...states.map((status) => ({ errcode: 0, errmsg: 'ok', status })),
      {
        status: 'SUCCESS',
        client_id: 'app',
        client_secret: 'secret',
        user_id: user,
        staffId: 'legacy',
        robot_name: ' Demo '
      }
    ]
    const http = new DingTalkHttp({ fetch: async () => Response.json(exchange.shift()) })
    const controller = new AbortController()
    const registration = new DingTalkRegistrationService(controller.signal, http)
    try {
      const { id, intervalMs } = await registration.start('bot')
      for (const _state of states) {
        expect(await registration.poll(id)).toBe('waiting')
        vi.setSystemTime(Date.now() + intervalMs)
      }
      expect(await registration.poll(id)).toBe('ready')
      let saved: unknown
      await registration.finish(id, async (bot, credentials, owner, name) => {
        saved = { bot, credentials, owner, name }
      })
      expect(saved).toEqual({
        bot: 'bot',
        credentials: { clientId: 'app', clientSecret: 'secret' },
        owner: expected,
        name: 'Demo'
      })
    } finally {
      controller.abort()
    }
  }
)

it.each([
  { status: 'FAIL', result: 'failed' },
  { status: 'EXPIRED', result: 'expired' }
])('ends registration without exposing credentials on $status', async ({ status, result }) => {
  const exchange = [
    { nonce: 'fixture-nonce' },
    { device_code: 'fixture-device', verification_uri_complete: 'https://scan.dingtalk.com/demo' },
    { status, client_id: 'fixture-app', client_secret: 'fixture-secret' }
  ]
  const http = new DingTalkHttp({ fetch: async () => Response.json(exchange.shift()) })
  const controller = new AbortController()
  const registration = new DingTalkRegistrationService(controller.signal, http)
  try {
    const { id } = await registration.start('fixture-bot')
    expect(await registration.poll(id)).toBe(result)
    await expect(
      registration.finish(id, async () => expect.fail('saved credentials'))
    ).rejects.toThrow('dingtalk_setup_failed')
  } finally {
    controller.abort()
  }
})

it('uses Orca’s registration source and aborts a polling request without saving credentials', async () => {
  vi.stubEnv('ORCA_DINGTALK_REGISTRATION_SOURCE', 'ORCA_TEST_SOURCE')
  const pollStarted = Promise.withResolvers<AbortSignal>()
  const http = new DingTalkHttp({
    fetch: async (input, init) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/init')) {
        expect(JSON.parse(String(init?.body))).toEqual({ source: 'ORCA_TEST_SOURCE' })
        return Response.json({ errcode: 0, nonce: 'nonce-fixture' })
      }
      if (url.pathname.endsWith('/begin')) {
        expect(JSON.parse(String(init?.body))).toEqual({ nonce: 'nonce-fixture' })
        return Response.json({
          device_code: 'private-device',
          verification_uri_complete: 'https://scan.dingtalk.com/demo',
          interval: 1
        })
      }
      const signal = init?.signal
      if (!signal) {
        throw new Error('poll must have an abort signal')
      }
      pollStarted.resolve(signal)
      await new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      )
      throw new Error('unexpected')
    }
  })
  const controller = new AbortController()
  const registration = new DingTalkRegistrationService(controller.signal, http)
  const start = await registration.start('fixture-bot')
  expect(JSON.stringify(start)).not.toContain('private-device')
  const pending = registration.poll(start.id)
  const signal = await pollStarted.promise
  registration.cancel(start.id)
  expect(signal.aborted).toBe(true)
  expect(await pending).toBe('expired')
  await expect(
    registration.finish(start.id, async () => expect.fail('credentials persisted'))
  ).rejects.toThrow('dingtalk_setup_failed')
})

it('keeps successful poll credentials on the host until an explicit finish', async () => {
  const exchange = [
    { nonce: 'fixture-nonce' },
    { device_code: 'fixture-device', verification_uri_complete: 'https://scan.dingtalk.com/demo' },
    { status: '  sUcCeSs ', client_id: 'fixture-app', client_secret: 'fixture-secret' }
  ]
  const http = new DingTalkHttp({ fetch: async () => Response.json(exchange.shift()) })
  const controller = new AbortController()
  const registration = new DingTalkRegistrationService(controller.signal, http)
  const { id } = await registration.start('fixture-bot')
  expect(await registration.poll(id)).toBe('ready')
  let saved: unknown
  await registration.finish(id, async (bot, creds, owner) => {
    saved = { bot, creds, owner }
  })
  expect(saved).toEqual({
    bot: 'fixture-bot',
    creds: { clientId: 'fixture-app', clientSecret: 'fixture-secret' },
    owner: undefined
  })
  expect(await registration.poll(id)).toBe('expired')
})
