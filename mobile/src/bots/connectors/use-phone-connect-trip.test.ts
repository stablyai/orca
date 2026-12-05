// The phone's connect trip, through its real hook and RPC operations: a page Orca's browser can show (the
// host's own, or a paired computer's relayed here) keeps today's trip; only where nothing can, on a host that
// takes it back, the page moves to this phone's browser and "Open Orca"'s link redeems on that host alone.
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CONNECTOR_SIGN_IN_ON_PHONE_RUNTIME_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import {
  createFakeRpcClient,
  type FakeRpcClient
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { sendHostStatusRead } from '../../query/host-status-query'
import { usePastedGoogleSignIn } from './connect-in-phone-browser'
import { publishConnectorReturnReach, takeConnectorReturn } from './connector-return-link'
import { usePhoneConnectTrips } from './use-phone-connect-trip'

const opened = vi.hoisted((): string[] => [])
vi.mock('../../platform/external-links/external-link', () => ({
  canOpenExternalLink: () => true,
  openExternalLink: async (url: string) => {
    opened.push(url)
    return true
  }
}))

const AUTHORIZE = 'https://linear.app/oauth/authorize?state=s'
const RESULT = 'r'.repeat(43)
const LINKED = { workspace: { id: 'w1' }, install: 'installed' }

type Trips = ReturnType<typeof usePhoneConnectTrips>
type Pasted = ReturnType<typeof usePastedGoogleSignIn>
let trips: Trips | null = null
let pasted: Pasted | null = null
let renderer: ReactTestRenderer | null = null

function Harness({ client }: { client: FakeRpcClient }) {
  trips = usePhoneConnectTrips(client, 'wt-1', { show: () => {}, reopen: () => {} })
  const here =
    trips.current?.source === 'google' && trips.current.trip.status === 'waiting'
      ? (trips.current.trip.here ?? null)
      : null
  pasted = usePastedGoogleSignIn(here, trips.finish, () => trips?.cancel('google'))
  return null
}

let answered = 0
/** Answers the oldest request still open, which must be `method`; returns its params. */
async function answer(client: FakeRpcClient, method: string, result: unknown): Promise<unknown> {
  const request = client.requests[answered]
  expect(request?.method).toBe(method)
  answered += 1
  await act(async () => {
    request!.resolve({ id: `rpc-${answered}`, ok: true, result, _meta: { runtimeId: 'r1' } })
  })
  return request!.args[1]
}

async function connected(capabilities: string[]): Promise<FakeRpcClient> {
  const client = createFakeRpcClient({ getLastConnectedAt: () => 1, getGeneration: () => 1 })
  void sendHostStatusRead(client)
  await answer(client, 'status.get', { capabilities })
  await act(async () => {
    renderer = create(createElement(Harness, { client }))
  })
  // Linear's setup page is the one shown, so an ended trip stays on it.
  trips!.shown.current = { source: 'linear', refresh: async () => {} }
  return client
}

async function startLinear(client: FakeRpcClient): Promise<void> {
  act(() => trips!.start({ source: 'linear', switchAccount: false }))
  expect(
    await answer(client, 'bots.connect.start', {
      ok: true,
      value: { tripId: 't1', authorizeUrl: AUTHORIZE }
    })
  ).toEqual({
    source: 'linear',
    switchAccount: false
  })
}

beforeEach(() => {
  answered = 0
  opened.length = 0
})
afterEach(() => {
  publishConnectorReturnReach(false)
  act(() => renderer?.unmount())
  renderer = null
  trips = null
  pasted = null
})

it("keeps today's trip when Orca's browser shows the page", async () => {
  const client = await connected([CONNECTOR_SIGN_IN_ON_PHONE_RUNTIME_CAPABILITY])
  await startLinear(client)
  await answer(client, 'browser.tabCreate', { browserPageId: 'p1' })
  expect(trips!.current?.trip).toMatchObject({ status: 'waiting', page: { url: AUTHORIZE } })
  expect(client.requests[answered]?.method).toBe('bots.connect.wait')
  expect(opened).toEqual([])
})

it("keeps today's not-routed on a host that can't take the sign-in back", async () => {
  const client = await connected([])
  await startLinear(client)
  await answer(client, 'browser.tabCreate', null)
  expect(client.requests.slice(answered).map((request) => request.method)).toEqual([
    'bots.connect.cancel'
  ])
  expect(trips!.current?.trip).toEqual({ status: 'failed', error: 'not_routed' })
  expect(opened).toEqual([])
})

it("keeps Linear's and GitHub's not-routed where Open Orca's link can't reach the waiting trip", async () => {
  const client = await connected([CONNECTOR_SIGN_IN_ON_PHONE_RUNTIME_CAPABILITY])
  await startLinear(client)
  await answer(client, 'browser.tabCreate', null)
  expect(trips!.current?.trip).toEqual({ status: 'failed', error: 'not_routed' })
  await answer(client, 'bots.connect.cancel', { ok: true, value: null })

  trips!.shown.current = { source: 'github', refresh: async () => {} }
  act(() => trips!.start({ source: 'github', switchAccount: false }))
  await answer(client, 'bots.connect.start', {
    ok: true,
    value: { tripId: 't2', authorizeUrl: 'https://github.com/login/oauth/authorize?state=s' }
  })
  await answer(client, 'browser.tabCreate', null)
  expect(trips!.current).toMatchObject({
    source: 'github',
    trip: { status: 'failed', error: 'not_routed' }
  })
  expect(client.requests.slice(answered).map((request) => request.method)).toEqual([
    'bots.connect.cancel'
  ])
  expect(opened).toEqual([])
})

it("opens the page in this phone's browser and redeems its own Open Orca link on its host", async () => {
  publishConnectorReturnReach(true)
  const client = await connected([CONNECTOR_SIGN_IN_ON_PHONE_RUNTIME_CAPABILITY])
  await startLinear(client)
  await answer(client, 'browser.tabCreate', null)
  expect(
    await answer(client, 'bots.connect.start', {
      ok: true,
      value: { tripId: 't2', authorizeUrl: AUTHORIZE }
    })
  ).toEqual({ source: 'linear', switchAccount: false, returnTo: 'client' })
  expect(opened).toEqual([AUTHORIZE])
  expect(trips!.current?.trip).toMatchObject({ status: 'waiting', page: null, here: AUTHORIZE })

  // Another source's link finds no trip waiting here and is dropped.
  expect(takeConnectorReturn(`orca://github/link?t=${RESULT}`)).toBe(true)
  expect(client.requests).toHaveLength(answered)

  await act(async () => {
    takeConnectorReturn(`orca://linear/link?t=${RESULT}`)
  })
  expect(await answer(client, 'bots.connect.redeem', { ok: true, value: LINKED })).toEqual({
    source: 'linear',
    result: RESULT
  })
  expect(trips!.current?.trip).toEqual({ status: 'linked', link: LINKED })
  // Spent: a second link reaches no host.
  expect(takeConnectorReturn(`orca://linear/link?t=${RESULT}`)).toBe(true)
  expect(client.requests).toHaveLength(answered)
})

it("moves only Google's page to this phone's browser; the pasted address finishes the host's own flow", async () => {
  const client = await connected([CONNECTOR_SIGN_IN_ON_PHONE_RUNTIME_CAPABILITY])
  trips!.shown.current = { source: 'google', refresh: async () => {} }
  const google = 'https://accounts.google.com/o/oauth2/v2/auth?state=g'
  await act(async () => trips!.start({ source: 'google' }))
  await answer(client, 'google.signIn.start', {
    flowId: 'f1',
    revision: 1,
    phase: 'waiting',
    prompt: { authorizeUrl: google }
  })
  await answer(client, 'browser.tabCreate', null)
  expect(opened).toEqual([google])
  expect(trips!.current?.trip).toMatchObject({ status: 'waiting', here: google })
  expect(client.requests[answered]?.method).toBe('google.signIn.wait')

  const address = 'http://127.0.0.1:5000/callback?state=g&code=c'
  void trips!.finish!(address)
  expect(client.requests.at(-1)?.method).toBe('google.finishSignIn')
  expect(client.requests.at(-1)?.args[1]).toEqual({ flowId: 'f1', address })
})

it('resets Google paste state on retry after a failed token exchange', async () => {
  const client = await connected([CONNECTOR_SIGN_IN_ON_PHONE_RUNTIME_CAPABILITY])
  trips!.shown.current = { source: 'google', refresh: async () => {} }
  const google1 = 'https://accounts.google.com/o/oauth2/v2/auth?state=g1'
  await act(async () => trips!.start({ source: 'google' }))
  await answer(client, 'google.signIn.start', {
    flowId: 'f1',
    revision: 1,
    phase: 'waiting',
    prompt: { authorizeUrl: google1 }
  })
  await answer(client, 'browser.tabCreate', null)
  expect(pasted!.attempt).toEqual({ url: google1, finishing: false })

  const wait1 = client.requests[answered]
  expect(wait1?.method).toBe('google.signIn.wait')
  answered += 1

  const address1 = 'http://127.0.0.1:5000/google/callback?state=g1&code=c1'
  act(() => pasted!.finish(address1))
  expect(pasted!.attempt).toEqual({ url: google1, finishing: true })
  await answer(client, 'google.finishSignIn', {
    flowId: 'f1',
    revision: 2,
    phase: 'verifying'
  })
  await act(async () => {
    wait1!.resolve({
      id: 'rpc-wait-1',
      ok: true,
      result: { flowId: 'f1', revision: 3, phase: 'failed', error: 'exchange failed' },
      _meta: { runtimeId: 'r1' }
    })
  })
  expect(trips!.current?.trip).toEqual({ status: 'failed', error: 'exchange failed' })

  const google2 = 'https://accounts.google.com/o/oauth2/v2/auth?state=g2'
  await act(async () => trips!.start({ source: 'google' }))
  await answer(client, 'google.signIn.start', {
    flowId: 'f2',
    revision: 1,
    phase: 'waiting',
    prompt: { authorizeUrl: google2 }
  })
  await answer(client, 'browser.tabCreate', null)
  expect(pasted!.attempt).toEqual({ url: google2, finishing: false })
  expect(pasted!.error).toBeNull()

  const address2 = 'http://127.0.0.1:5000/google/callback?state=g2&code=c2'
  act(() => pasted!.finish(address2))
  expect(client.requests.at(-1)?.method).toBe('google.finishSignIn')
  expect(client.requests.at(-1)?.args[1]).toEqual({ flowId: 'f2', address: address2 })
})

it('releases a phone-browser return listener and host fallback on unmount', async () => {
  publishConnectorReturnReach(true)
  const client = await connected([CONNECTOR_SIGN_IN_ON_PHONE_RUNTIME_CAPABILITY])
  await startLinear(client)
  await answer(client, 'browser.tabCreate', null)
  await answer(client, 'bots.connect.start', {
    ok: true,
    value: { tripId: 't2', authorizeUrl: AUTHORIZE }
  })
  act(() => renderer!.unmount())
  renderer = null
  expect(client.requests.slice(answered).map((request) => request.method)).toEqual([
    'bots.connect.cancel'
  ])
  expect(takeConnectorReturn(`orca://linear/link?t=${RESULT}`)).toBe(true)
  expect(client.requests.slice(answered).map((request) => request.method)).toEqual([
    'bots.connect.cancel'
  ])
})

it('drops a replaced fallback start that finishes in flight without opening or cancelling the newer trip', async () => {
  publishConnectorReturnReach(true)
  const client = await connected([CONNECTOR_SIGN_IN_ON_PHONE_RUNTIME_CAPABILITY])
  await startLinear(client)
  await answer(client, 'browser.tabCreate', null)
  const staleFallback = client.requests[answered]
  expect(staleFallback?.method).toBe('bots.connect.start')
  answered += 1

  act(() => trips!.start({ source: 'linear', switchAccount: true }))
  const newerStart = client.requests[answered]
  expect(newerStart?.method).toBe('bots.connect.start')
  expect(newerStart?.args[1]).toEqual({ source: 'linear', switchAccount: true })
  answered += 1

  await act(async () => {
    staleFallback!.resolve({
      id: 'rpc-stale',
      ok: true,
      result: { ok: true, value: { tripId: 't-stale', authorizeUrl: AUTHORIZE } },
      _meta: { runtimeId: 'r1' }
    })
  })
  expect(opened).toEqual([])
  expect(client.requests.slice(answered)).toEqual([])
  expect(takeConnectorReturn(`orca://linear/link?t=${RESULT}`)).toBe(true)
  expect(client.requests.slice(answered)).toEqual([])
})
