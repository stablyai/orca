// A connect trip a phone finishes in its own browser: the host skips its loopback, and only that trip's own
// "Open Orca" result redeems, once. Cloud replies are orca-cloud's connector-connect-routes.ts: 200
// {authorizeUrl} to a start, and 200 ConnectorConnectRedeem or 409 {error} to a redeem.
import { afterEach, expect, it } from 'vitest'
import { CONNECTOR_PATHS } from '../../../../shared/connectors/connector-cloud-contract'
import { ConnectorAccountTransport } from '../../../connector-cloud/connector-transport'
import { FakeConnectorCloud } from '../../../connector-cloud/fake-connector-cloud.test-fixture'
import type { RpcContext } from '../core'
import { BOT_CONNECT_METHODS } from './bots-connect'

const START = `${CONNECTOR_PATHS.github}/connect`
const REDEEM = `${CONNECTOR_PATHS.github}/connect/redeem`
const LINEAR_START = `${CONNECTOR_PATHS.linear}/connect`
const LINEAR_REDEEM = `${CONNECTOR_PATHS.linear}/connect/redeem`
const RESULT = 'r'.repeat(43)
const NONCE = 'n'.repeat(43)
const LINKED = {
  identity: { userId: '7', name: 'Ada', handle: 'ada' },
  install: 'installed'
}

const fake = new FakeConnectorCloud()
let currentAccount: string | null | undefined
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
    bots: { assertEnabled: () => {} },
    getConnectorCloud: () => {
      const transport = new ConnectorAccountTransport(fake.origin, fake.mintFor('ada'), fake.fetch)
      return currentAccount === undefined
        ? transport
        : Object.assign(transport, { knownAccount: () => currentAccount })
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
  return handler(method.params.parse(params), context)
}

afterEach(async () => {
  currentAccount = undefined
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

it("keeps today's loopback trip without returnTo, which voids a forwarded one", async () => {
  await call('bots.connect.start', { source: 'github', switchAccount: false, returnTo: 'client' })
  await call('bots.connect.start', { source: 'github', switchAccount: false })
  const [, loopback] = fake.requestsTo(START).map((request) => request.body)
  expect(loopback).toEqual({
    v: 1,
    loopbackPort: expect.any(Number),
    loopbackNonce: expect.any(String)
  })
  expect(await call('bots.connect.redeem', { source: 'github', result: RESULT })).toEqual({
    ok: false,
    error: 'expired'
  })
  expect(fake.requestsTo(REDEEM)).toHaveLength(0)
})

it("keeps a newer trip's fallback when an aborted returnTo start finishes late", async () => {
  fake.holdBefore.add(START)
  const first = call('bots.connect.start', {
    source: 'github',
    switchAccount: false,
    returnTo: 'client'
  })
  while (fake.requestsTo(START).length < 1) {
    await Promise.resolve()
  }
  fake.holdBefore.delete(START)
  const second = await call('bots.connect.start', {
    source: 'github',
    switchAccount: false,
    returnTo: 'client'
  })
  expect(second.ok).toBe(true)

  fake.release(START)
  expect(await first).toEqual({ ok: false, error: 'cancelled' })

  fake.forced.set(REDEEM, { status: 200, body: LINKED })
  expect(await call('bots.connect.redeem', { source: 'github', result: RESULT })).toEqual({
    ok: true,
    value: LINKED
  })
})

it('refuses Slack identity-linking calls when team sharing is off without touching Orca Cloud', async () => {
  const before = process.env.ORCA_TEST_TEAM_SHARING
  delete process.env.ORCA_TEST_TEAM_SHARING
  try {
    await expect(
      call('bots.connect.start', { source: 'slack', switchAccount: false, returnTo: 'client' })
    ).rejects.toThrow('Sharing with teammates is not on for this Orca account.')
    await expect(call('bots.connect.cancel', { source: 'slack' })).rejects.toThrow(
      'Sharing with teammates is not on for this Orca account.'
    )
    await expect(call('bots.connect.redeem', { source: 'slack', result: RESULT })).rejects.toThrow(
      'Sharing with teammates is not on for this Orca account.'
    )
    expect(fake.requests).toEqual([])
  } finally {
    if (before !== undefined) {
      process.env.ORCA_TEST_TEAM_SHARING = before
    }
  }
})

it('forwards clientLoopback to cloud and binds redeem to the starting attempt and host account', async () => {
  currentAccount = 'acct-ada'
  const first = await call('bots.connect.start', {
    source: 'linear',
    switchAccount: false,
    returnTo: 'client',
    clientLoopback: { port: 45_123, nonce: NONCE }
  })
  if (!first.ok) {
    throw new Error(first.error)
  }
  expect(first.value.clientLoopback).toBe(true)
  expect(fake.requestsTo(LINEAR_START).map((request) => request.body)).toEqual([
    { v: 1, loopbackPort: 45_123, loopbackNonce: NONCE, loginKey: expect.any(String) }
  ])

  const second = await call('bots.connect.start', {
    source: 'linear',
    switchAccount: false,
    returnTo: 'client',
    clientLoopback: { port: 45_124, nonce: NONCE }
  })
  if (!second.ok) {
    throw new Error(second.error)
  }

  // First attempt's tripId is rejected without hitting cloud or dropping the newer attempt.
  expect(
    await call('bots.connect.redeem', {
      source: 'linear',
      result: RESULT,
      tripId: first.value.tripId
    })
  ).toEqual({ ok: false, error: 'expired' })
  expect(fake.requestsTo(LINEAR_REDEEM)).toHaveLength(0)

  // Account switch on the host refuses redemption without touching cloud.
  currentAccount = 'acct-bob'
  expect(
    await call('bots.connect.redeem', {
      source: 'linear',
      result: RESULT,
      tripId: second.value.tripId
    })
  ).toEqual({ ok: false, error: 'account_changed' })
  expect(fake.requestsTo(LINEAR_REDEEM)).toHaveLength(0)

  // Fresh attempt with matching account and tripId redeems cleanly.
  const third = await call('bots.connect.start', {
    source: 'linear',
    switchAccount: false,
    returnTo: 'client',
    clientLoopback: { port: 45_125, nonce: NONCE }
  })
  if (!third.ok) {
    throw new Error(third.error)
  }
  fake.forced.set(LINEAR_REDEEM, { status: 200, body: LINKED })
  expect(
    await call('bots.connect.redeem', {
      source: 'linear',
      result: RESULT,
      tripId: third.value.tripId
    })
  ).toEqual({ ok: true, value: LINKED })
})
