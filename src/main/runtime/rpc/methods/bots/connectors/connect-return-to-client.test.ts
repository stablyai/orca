// A connect trip a phone finishes in its own browser: the host skips its loopback, and only that trip's own
// "Open Orca" result redeems, once. Cloud replies are orca-cloud's connector-connect-routes.ts: 200
// {authorizeUrl} to a start, and 200 ConnectorConnectRedeem or 409 {error} to a redeem.
import { afterEach, expect, it, vi } from 'vitest'
import { CONNECTOR_PATHS } from '#shared/connectors/connector-cloud-contract'
import {
  cancelConnectorConnect,
  connectConnector,
  redeemConnectorFallback
} from '../../../../../connector-cloud/connector-connect'
import { sealConnectLogin } from '../../../../../../../cloud/packages/connector-contract/src/connect-login-seal'
import { ConnectorAccountTransport } from '../../../../../connector-cloud/connector-transport'
import { FakeConnectorCloud } from '../../../../../connector-cloud/fake-connector-cloud.test-fixture'
import type { RpcContext } from '../../../core'
import { BOT_CONNECT_METHODS } from './bots-connect'

const START = `${CONNECTOR_PATHS.github}/connect`
const REDEEM = `${CONNECTOR_PATHS.github}/connect/redeem`
const LINEAR_START = `${CONNECTOR_PATHS.linear}/connect`
const RESULT = 'r'.repeat(43)
const LINKED = {
  identity: { userId: '7', name: 'Ada', handle: 'ada' },
  install: 'installed'
}

const fake = new FakeConnectorCloud()
fake.forced.set(START, {
  status: 200,
  body: { authorizeUrl: 'https://github.com/login/oauth/authorize?state=s' }
})
fake.forced.set(LINEAR_START, {
  status: 200,
  body: { authorizeUrl: 'https://linear.app/oauth/authorize?state=s' }
})
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the methods read only these runtime members.
const context = {
  caller: { kind: 'mobile' },
  runtime: {
    parts: {
      bots: {
        notifyConnectorStatusChanged: () => {},
        getConnectorCloud: () =>
          new ConnectorAccountTransport(fake.origin, fake.mintFor('ada'), fake.fetch),
        records: { assertEnabled: () => {} }
      }
    }
  }
} as unknown as RpcContext

type Method = (typeof BOT_CONNECT_METHODS)[number]

/** Runs a method as the server does: its own params parsed first. */
async function call<Name extends Method['name']>(
  name: Name,
  params: unknown
): Promise<Awaited<ReturnType<Extract<Method, { name: Name }>['handler']>>> {
  const method = BOT_CONNECT_METHODS.find(
    (entry): entry is Extract<Method, { name: Name }> => entry.name === name
  )!
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `method` parses these params itself, as the server does before its handler runs.
  const handler = method.handler as (parsed: unknown, context: RpcContext) => Promise<never>
  return handler(method.params?.parse(params), context)
}

afterEach(async () => {
  fake.release(START)
  fake.release(LINEAR_START)
  await call('bots.connect.cancel', { source: 'github' })
  await call('bots.connect.cancel', { source: 'linear' })
  fake.requests.length = 0
})

it("skips the host's loopback, and redeems only its own trip's result, once", async () => {
  const started = await call('bots.connect.start', {
    source: 'github',
    switchAccount: false,
    returnTo: 'client'
  })
  if (!started.ok) {
    throw new Error(started.error)
  }
  expect(fake.requestsTo(START).map((request) => request.body)).toEqual([{ v: 1 }])
  const { tripId } = started.value
  expect(await call('bots.connect.wait', { tripId })).toEqual({
    state: 'done',
    result: { ok: true, value: null }
  })

  // Another source has no trip here, so its link never reaches the cloud.
  expect(await call('bots.connect.redeem', { source: 'linear', result: RESULT })).toEqual({
    ok: false,
    error: 'expired'
  })
  // A stranger's result: the cloud refuses another account's trip, and this one still waits.
  fake.forced.set(REDEEM, { status: 409, body: { error: 'wrong_account' } })
  expect(await call('bots.connect.redeem', { source: 'github', result: RESULT })).toEqual({
    ok: false,
    error: 'wrong_account'
  })
  fake.forced.set(REDEEM, { status: 200, body: LINKED })
  expect(await call('bots.connect.redeem', { source: 'github', result: RESULT })).toEqual({
    ok: true,
    value: LINKED
  })
  expect(await call('bots.connect.redeem', { source: 'github', result: RESULT })).toEqual({
    ok: false,
    error: 'expired'
  })
  expect(fake.requestsTo(REDEEM)).toHaveLength(2)
})

it('sends a second start only once a slow first one is answered, so the newest reaches the cloud last', async () => {
  const start = (addAccess: { workspace: string }) =>
    call('bots.connect.start', {
      source: 'github',
      switchAccount: false,
      addAccess,
      returnTo: 'client'
    })
  const sent = () => fake.requestsTo(START).map(({ body }) => body)
  const [slow, skipped, newest, later] = ['slow', 'skipped', 'newest', 'later'].map(
    (workspace) => ({ workspace })
  )
  fake.holdBefore.add(START)
  const first = start(slow)
  await vi.waitFor(() => expect(sent()).toHaveLength(1))
  fake.holdBefore.delete(START)
  const second = start(skipped)
  const third = start(newest)
  // As many turns as the first one's request needed, many times over.
  for (let turn = 0; turn < 1000; turn += 1) {
    await Promise.resolve()
  }
  expect(sent()).toEqual([{ v: 1, addAccess: slow }])

  fake.release(START)
  expect(await first).toEqual({ ok: false, error: 'cancelled' })
  expect(await second).toEqual({ ok: false, error: 'cancelled' })
  expect((await third).ok).toBe(true)
  // Its page is open and nobody signed in yet: starting again still goes out.
  expect((await start(later)).ok).toBe(true)
  expect(sent()).toEqual([slow, newest, later].map((addAccess) => ({ v: 1, addAccess })))

  fake.forced.set(REDEEM, { status: 200, body: LINKED })
  expect(await call('bots.connect.redeem', { source: 'github', result: RESULT })).toEqual({
    ok: true,
    value: LINKED
  })
})

it('ends a named trip only while no newer one took its place', async () => {
  const start = async () => {
    const started = await call('bots.connect.start', {
      source: 'github',
      switchAccount: false,
      returnTo: 'client'
    })
    return started.ok ? started.value.tripId : ''
  }
  const redeem = () => call('bots.connect.redeem', { source: 'github', result: RESULT })
  fake.forced.set(REDEEM, { status: 200, body: LINKED })
  const older = await start()
  await start()
  await call('bots.connect.cancel', { source: 'github', tripId: older })
  const other = await call('bots.connect.start', {
    source: 'linear',
    switchAccount: false,
    returnTo: 'client'
  })
  const linear = other.ok ? other.value.tripId : ''
  await call('bots.connect.cancel', { source: 'github', tripId: linear })
  expect(await redeem()).toEqual({ ok: true, value: LINKED })

  await call('bots.connect.cancel', { source: 'github', tripId: await start() })
  expect(await redeem()).toEqual({ ok: false, error: 'expired' })
})

it.each(['loopback', 'client'] as const)(
  'keeps no login of a trip cancelled or replaced while it was redeemed (%s)',
  async (way) => {
    const kept: string[] = []
    /** Runs one Linear trip up to its redeem, which the cloud answers once `answer` runs. */
    async function trip(login: string) {
      const asked = Promise.withResolvers<void>()
      const answered = Promise.withResolvers<void>()
      let start: Parameters<Parameters<typeof connectConnector>[1]['startConnect']>[1]
      const client: Parameters<typeof connectConnector>[1] = {
        startConnect: async (_source, options) => {
          start = options
          return { ok: true, value: { authorizeUrl: 'https://linear.example/authorize' } }
        },
        redeemConnect: async () => {
          asked.resolve()
          await answered.promise
          const issued = { accessToken: login, refreshToken: login, expiresAt: 9, clientId: 'app' }
          const sealedLogin = sealConnectLogin(start.loginKey!, issued)
          return {
            ok: true,
            value: { identity: LINKED.identity, install: 'installed', sealedLogin }
          }
        }
      }
      const keepLogin = ({ accessToken }: { accessToken: string }) => void kept.push(accessToken)
      const connecting = connectConnector('linear', client, {
        switchAccount: false,
        keepLogin,
        openExternal: async () => {
          if (start.loopback) {
            const { port, nonce } = start.loopback
            void fetch(`http://127.0.0.1:${port}/connector/done?r=${RESULT}&n=${nonce}`)
          }
        },
        ...(way === 'client' ? { returnTo: 'client' } : {})
      })
      const ended =
        way === 'client'
          ? connecting.then(() => redeemConnectorFallback('linear', client, RESULT, keepLogin))
          : connecting
      await asked.promise
      return async () => {
        answered.resolve()
        expect(await ended).toMatchObject({ ok: true })
      }
    }
    const cancelled = await trip('cancelled')
    cancelConnectorConnect('linear')
    await cancelled()
    expect(kept).toEqual([])

    const older = await trip('older')
    const newer = await trip('newer')
    await newer()
    await older()
    expect(kept).toEqual(['newer'])
  }
)
