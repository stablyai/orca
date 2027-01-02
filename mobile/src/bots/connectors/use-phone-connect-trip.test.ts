// The phone's connect trip, through its real hook and RPC operations: a page Orca's browser can show (the
// host's own, or a paired computer's relayed here) keeps today's trip; only where nothing can, on a host that
// takes it back, the page moves to this phone's browser and "Open Orca"'s link redeems on that host alone.
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CONNECTOR_SIGN_IN_ON_PHONE_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'
import { parseConnectorLinkUrl } from '#shared/connectors/connector-return-link-url'
import {
  onPageConnectorReturn,
  publishPageConnectorReturnWaiting
} from '../../mobile-web-shell/bridge/page-lifecycle/bridge-connector-return'
import { BRIDGE_CONNECTOR_RETURN_GRANT } from '../../mobile-web-shell/bridge/protocol/bridge-frame-fields'
import {
  createFakeBridgePortPair,
  disposeBridgePortPair
} from '../../mobile-web-shell/bridge/test-support/bridge-port-pair-test-harness'
import { createBridgeHost } from '../../mobile-web-shell/host-bridge/bridge-host'
import { MOBILE_WEB_SHELL_GRANTS } from '../../mobile-web-shell/routing/page-route-policy'
import {
  clearShellConnectorReturnClaim,
  forwardConnectorReturnToShell,
  updateShellConnectorReturnClaim,
  type ShellConnectorReturnOwner
} from '../../mobile-web-shell/session/shell-connector-returns'
import {
  createFakeRpcClient,
  type FakeRpcClient
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { sendHostStatusRead } from '../../query/host-status-query'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { usePastedGoogleSignIn } from './connect-in-phone-browser'
import {
  deliverConnectorReturn,
  hasWaitingConnectorReturn,
  publishConnectorReturnClaimPublisher,
  publishConnectorReturnReach
} from './connector-return-link'
import type { ConnectorPage } from './connector-pages'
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
let trips: Trips | null = null
let renderer: ReactTestRenderer | null = null

function Harness({ client }: { client: RpcClient }) {
  trips = usePhoneConnectTrips(client, 'wt-1', {
    show: () => {},
    reopen: (back) => reopened.push(back)
  })
  const here =
    trips.current?.source === 'google' && trips.current.trip.status === 'waiting'
      ? (trips.current.trip.here ?? null)
      : null
  usePastedGoogleSignIn(here, trips.finish, () => trips?.cancel())
  return null
}

const reopened: ConnectorPage[] = []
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
  reopened.length = 0
})
afterEach(() => {
  publishConnectorReturnReach(false)
  act(() => renderer?.unmount())
  renderer = null
  trips = null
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
  expect(deliverConnectorReturn({ source: 'linear', token: RESULT })).toBe(false)
  expect(client.requests.slice(answered)).toEqual([])
})

// An older host ends its newest sign-in whatever id it is given, so a late cancel must not follow a new start.
it('ends only its own sign-in: by its id once the host answered, and none after a newer start', async () => {
  const client = await connected([])
  const begun = (tripId: string) => ({ ok: true, value: { tripId, authorizeUrl: AUTHORIZE } })
  await startLinear(client)
  act(() => trips!.cancel())
  // Skips the page the first sign-in asked for.
  answered += 1
  expect(await answer(client, 'bots.connect.cancel', {})).toEqual({
    source: 'linear',
    tripId: 't1'
  })

  act(() => trips!.start({ source: 'linear', switchAccount: false }))
  act(() => trips!.cancel())
  act(() => trips!.cancel())
  expect(client.requests).toHaveLength(answered + 1)
  act(() => trips!.start({ source: 'github', switchAccount: false }))
  await answer(client, 'bots.connect.start', begun('t2'))
  // Skips GitHub's start, which stays unanswered.
  answered += 1
  expect(await answer(client, 'bots.connect.cancel', {})).toEqual({
    source: 'linear',
    tripId: 't2'
  })

  act(() => trips!.start({ source: 'linear', switchAccount: false }))
  act(() => trips!.cancel())
  act(() => trips!.start({ source: 'linear', switchAccount: true }))
  await answer(client, 'bots.connect.start', begun('t3'))
  expect(client.requests.slice(answered).map((request) => request.method)).toEqual([
    'bots.connect.start'
  ])
})

it('routes GitHub Open Orca links strictly to the claiming document, resists stray links, and blocks resume swap through redemption', async () => {
  const previousDocument = globalThis.document
  // Minimal idle DOM stub so createPageSwapSafety answers true when no trip is active.
  const idleDoc = {
    addEventListener: () => {},
    querySelectorAll: () => [],
    querySelector: () => null
  }
  Object.defineProperty(globalThis, 'document', {
    value: idleDoc,
    configurable: true,
    writable: true
  })

  let ownerA!: ShellConnectorReturnOwner
  let ownerB!: ShellConnectorReturnOwner
  const hostA = createFakeBridgePortPair({
    rpc: createFakeRpcClient({ getLastConnectedAt: () => 1, getGeneration: () => 1 }),
    onConnectorReturnClaim: (sources, reassert) =>
      updateShellConnectorReturnClaim(ownerA, sources, reassert)
  })
  const hostB = createFakeBridgePortPair({
    onConnectorReturnClaim: (sources, reassert) =>
      updateShellConnectorReturnClaim(ownerB, sources, reassert)
  })
  ownerA = { deliver: (link) => hostA.host.sendConnectorReturn(link) }
  ownerB = { deliver: (link) => hostB.host.sendConnectorReturn(link) }
  const stopClaim = publishConnectorReturnClaimPublisher(hostA.client.claimConnectorReturns)
  const stopListener = onPageConnectorReturn(deliverConnectorReturn)
  const stopWaiting = publishPageConnectorReturnWaiting(hasWaitingConnectorReturn)
  try {
    await hostA.flush()
    await hostB.flush()
    const session = hostA.client.getShellSession()
    expect(session?.grants.native).toContain(BRIDGE_CONNECTOR_RETURN_GRANT)
    publishConnectorReturnReach(
      session?.grants.native.includes(BRIDGE_CONNECTOR_RETURN_GRANT) === true
    )

    // Baseline: an idle document approves resume swap before any trip starts.
    hostA.host.sendAppFrame({ type: 'appInactive' })
    hostA.host.sendAppFrame({ type: 'appResumed', round: 1, reloading: true })
    await hostA.flush()
    expect(hostA.readToShell()).toContainEqual({
      v: 1,
      type: 'notify',
      name: 'swapSafe',
      safe: true,
      round: 1
    })

    // Unclaimed return links are dropped instead of reaching any WebView.
    const validLink = parseConnectorLinkUrl(`orca://github/link?t=${RESULT}`)!
    expect(forwardConnectorReturnToShell(validLink)).toBe(false)
    expect(hostB.host.sendConnectorReturn(validLink)).toBe(false)

    void sendHostStatusRead(hostA.client)
    await hostA.flush()
    await answer(hostA.rpc, 'status.get', {
      capabilities: [CONNECTOR_SIGN_IN_ON_PHONE_RUNTIME_CAPABILITY]
    })
    await hostA.flush()

    await act(async () => {
      renderer = create(createElement(Harness, { client: hostA.client }))
    })
    trips!.shown.current = { source: 'github', refresh: async () => {} }
    act(() => trips!.start({ source: 'github', switchAccount: false }))
    await hostA.flush()
    await answer(hostA.rpc, 'bots.connect.start', {
      ok: true,
      value: { tripId: 't-gh-1', authorizeUrl: 'https://github.com/login/oauth/authorize?state=s1' }
    })
    await hostA.flush()
    await answer(hostA.rpc, 'browser.tabCreate', null)
    await hostA.flush()
    expect(
      await answer(hostA.rpc, 'bots.connect.start', {
        ok: true,
        value: {
          tripId: 't-gh-2',
          authorizeUrl: 'https://github.com/login/oauth/authorize?state=s2'
        }
      })
    ).toEqual({ source: 'github', switchAccount: false, returnTo: 'client' })
    await hostA.flush()
    expect(opened).toEqual(['https://github.com/login/oauth/authorize?state=s2'])
    expect(hasWaitingConnectorReturn()).toBe(true)

    // While waiting, resume swap must be refused.
    hostA.host.sendAppFrame({ type: 'appInactive' })
    hostA.host.sendAppFrame({ type: 'appResumed', round: 2, reloading: true })
    await hostA.flush()
    expect(hostA.readToShell()).toContainEqual({
      v: 1,
      type: 'notify',
      name: 'swapSafe',
      safe: false,
      round: 2
    })

    // A malformed code is ignored without hitting the server or ending the trip.
    const garbageLink = parseConnectorLinkUrl('orca://github/link?t=garbage')!
    await act(async () => {
      expect(forwardConnectorReturnToShell(garbageLink)).toBe(true)
      await hostA.flush()
    })
    expect(hostA.rpc.requests).toHaveLength(answered)

    // A stranger's wrong_account result leaves the trip waiting for the real link.
    const foreignLink = parseConnectorLinkUrl(`orca://github/link?t=${'x'.repeat(43)}`)!
    await act(async () => {
      expect(forwardConnectorReturnToShell(foreignLink)).toBe(true)
      await hostA.flush()
    })
    expect(
      await answer(hostA.rpc, 'bots.connect.redeem', { ok: false, error: 'wrong_account' })
    ).toEqual({
      source: 'github',
      result: 'x'.repeat(43)
    })
    await hostA.flush()
    expect(trips!.current?.trip).toMatchObject({ status: 'waiting' })

    // Deliver the legitimate return link; hostB never receives it, and resume swap stays blocked while redeem is in flight.
    hostA.host.sendAppFrame({ type: 'appInactive' })
    await hostA.flush()
    await act(async () => {
      expect(forwardConnectorReturnToShell(validLink)).toBe(true)
      await hostA.flush()
      await hostB.flush()
    })
    expect(hostB.readToPage().some((frame) => frame.type === 'connectorReturn')).toBe(false)
    expect(hostA.readToPage()).toContainEqual({
      v: 1,
      type: 'connectorReturn',
      source: 'github',
      token: RESULT
    })
    // bots.connect.redeem started after appInactive (not in sentBeforeLeaving) and is still in flight.
    expect(hostA.rpc.requests[answered]?.method).toBe('bots.connect.redeem')
    hostA.host.sendAppFrame({ type: 'appResumed', round: 3, reloading: true })
    await hostA.flush()
    expect(hostA.readToShell()).toContainEqual({
      v: 1,
      type: 'notify',
      name: 'swapSafe',
      safe: false,
      round: 3
    })

    expect(await answer(hostA.rpc, 'bots.connect.redeem', { ok: true, value: LINKED })).toEqual({
      source: 'github',
      result: RESULT
    })
    await hostA.flush()
    expect(trips!.current?.trip).toEqual({ status: 'linked', link: LINKED })
    // Claim released once linked: replays drop at the shell and resume swap is allowed again.
    expect(forwardConnectorReturnToShell(validLink)).toBe(false)
    hostA.host.sendAppFrame({ type: 'appInactive' })
    hostA.host.sendAppFrame({ type: 'appResumed', round: 4, reloading: true })
    await hostA.flush()
    expect(hostA.readToShell()).toContainEqual({
      v: 1,
      type: 'notify',
      name: 'swapSafe',
      safe: true,
      round: 4
    })
    expect(hostA.diagnostics).toEqual([])
    expect(hostB.diagnostics).toEqual([])
  } finally {
    stopWaiting()
    stopListener()
    stopClaim()
    clearShellConnectorReturnClaim(ownerA)
    clearShellConnectorReturnClaim(ownerB)
    await disposeBridgePortPair(hostA)
    await disposeBridgePortPair(hostB)
    Object.defineProperty(globalThis, 'document', {
      value: previousDocument,
      configurable: true,
      writable: true
    })
  }
})

it('refuses connectorReturn on legacy pages and preserves claims across host rebuilds', () => {
  const link = parseConnectorLinkUrl(`orca://github/link?t=${RESULT}`)!
  const legacyPosts: string[] = []
  const legacyHost = createBridgeHost({
    client: createFakeRpcClient(),
    post: (json) => {
      legacyPosts.push(json)
      return Promise.resolve()
    },
    buildId: 'build-legacy',
    sessionId: 'session-legacy',
    route: { pathname: '/h/host-a' },
    pageRoutes: ['/h/[hostId]'],
    routeGrants: MOBILE_WEB_SHELL_GRANTS,
    sessionEstablished: false,
    host: { id: 'host-a', name: 'Host A', endpoint: 'ws://host-a', lastConnected: 0 },
    readClientIdentity: () => 'device-a',
    readStorage: () => ({ storage: {}, storageOversize: [] }),
    onStorageWrite: () => {},
    onNavigate: () => {},
    serveNativeVerb: () => Promise.resolve({}),
    onExternalLink: () => {},
    onHaptic: () => {},
    onNavigateBack: () => 'popped',
    onPageFault: () => {},
    onPageReady: () => {},
    onPagePainted: () => {},
    onPageBackClaim: () => {},
    onPageLocation: () => {},
    onRouteParamClear: () => {},
    onRouteRefused: () => {}
  })
  legacyHost.receive(JSON.stringify({ v: 1, type: 'ready' }))
  expect(legacyHost.sendConnectorReturn(link)).toBe(false)
  expect(legacyPosts.some((json) => JSON.parse(json).type === 'connectorReturn')).toBe(false)

  legacyHost.receive(JSON.stringify({ v: 1, type: 'ready', connectorReturnFrames: true }))
  // Without an active claim, even a modern document refuses connector return delivery.
  expect(legacyHost.sendConnectorReturn(link)).toBe(false)
  legacyHost.receive(
    JSON.stringify({ v: 1, type: 'notify', name: 'connectorReturnClaim', sources: ['github'] })
  )
  const retained = legacyHost.readSessionBack()
  expect(retained.connectorReturnFrames).toBe(true)
  expect(retained.connectorReturnSources).toEqual(['github'])
  legacyHost.dispose()

  const rebuiltPosts: string[] = []
  const rebuiltHost = createBridgeHost({
    client: createFakeRpcClient(),
    post: (json) => {
      rebuiltPosts.push(json)
      return Promise.resolve()
    },
    buildId: 'build-modern',
    sessionId: 'session-legacy',
    route: { pathname: '/h/host-a' },
    pageRoutes: ['/h/[hostId]'],
    routeGrants: MOBILE_WEB_SHELL_GRANTS,
    sessionEstablished: true,
    sessionBack: retained,
    host: { id: 'host-a', name: 'Host A', endpoint: 'ws://host-a', lastConnected: 0 },
    readClientIdentity: () => 'device-a',
    readStorage: () => ({ storage: {}, storageOversize: [] }),
    onStorageWrite: () => {},
    onNavigate: () => {},
    serveNativeVerb: () => Promise.resolve({}),
    onExternalLink: () => {},
    onHaptic: () => {},
    onNavigateBack: () => 'popped',
    onPageFault: () => {},
    onPageReady: () => {},
    onPagePainted: () => {},
    onPageBackClaim: () => {},
    onPageLocation: () => {},
    onRouteParamClear: () => {},
    onRouteRefused: () => {}
  })
  expect(rebuiltHost.sendConnectorReturn(link)).toBe(true)
  expect(rebuiltPosts).toEqual([
    JSON.stringify({ v: 1, type: 'connectorReturn', source: 'github', token: RESULT })
  ])
  rebuiltHost.dispose()
})

it('does not let a keyboard-inset reassert from an earlier claimant steal same-provider ownership', async () => {
  let ownerA!: ShellConnectorReturnOwner
  let ownerB!: ShellConnectorReturnOwner
  const hostA = createFakeBridgePortPair({
    onConnectorReturnClaim: (sources, reassert) =>
      updateShellConnectorReturnClaim(ownerA, sources, reassert)
  })
  const hostB = createFakeBridgePortPair({
    onConnectorReturnClaim: (sources, reassert) =>
      updateShellConnectorReturnClaim(ownerB, sources, reassert)
  })
  ownerA = { deliver: (link) => hostA.host.sendConnectorReturn(link) }
  ownerB = { deliver: (link) => hostB.host.sendConnectorReturn(link) }
  try {
    await hostA.flush()
    await hostB.flush()
    hostA.client.claimConnectorReturns(['github'])
    await hostA.flush()
    hostB.client.claimConnectorReturns(['github'])
    await hostB.flush()

    // Document A receives a keyboard-inset init and reasserts its claim: B must keep ownership.
    hostA.host.publishKeyboardInset(280)
    await hostA.flush()

    // Document A starts an unrelated Slack trip and sends [github, slack]: B still keeps GitHub ownership.
    hostA.client.claimConnectorReturns(['github', 'slack'])
    await hostA.flush()

    const link = parseConnectorLinkUrl(`orca://github/link?t=${RESULT}`)!
    expect(forwardConnectorReturnToShell(link)).toBe(true)
    await hostA.flush()
    await hostB.flush()
    expect(hostA.readToPage().some((frame) => frame.type === 'connectorReturn')).toBe(false)
    expect(hostB.readToPage()).toContainEqual({
      v: 1,
      type: 'connectorReturn',
      source: 'github',
      token: RESULT
    })

    // Overlapping ready/reassert between B and A still keeps B as the newest GitHub claimant.
    hostB.host.receive(JSON.stringify({ v: 1, type: 'ready', connectorReturnFrames: true }))
    hostA.host.receive(JSON.stringify({ v: 1, type: 'ready', connectorReturnFrames: true }))
    await hostA.flush()
    await hostB.flush()
    const link2 = parseConnectorLinkUrl(`orca://github/link?t=${'z'.repeat(43)}`)!
    expect(forwardConnectorReturnToShell(link2)).toBe(true)
    await hostA.flush()
    await hostB.flush()
    expect(hostB.readToPage()).toContainEqual({
      v: 1,
      type: 'connectorReturn',
      source: 'github',
      token: 'z'.repeat(43)
    })

    // Once B finishes and releases GitHub, A's remaining GitHub claim takes over automatically.
    hostB.client.claimConnectorReturns([])
    await hostB.flush()
    const link3 = parseConnectorLinkUrl(`orca://github/link?t=${'y'.repeat(43)}`)!
    expect(forwardConnectorReturnToShell(link3)).toBe(true)
    await hostA.flush()
    expect(hostA.readToPage()).toContainEqual({
      v: 1,
      type: 'connectorReturn',
      source: 'github',
      token: 'y'.repeat(43)
    })
  } finally {
    clearShellConnectorReturnClaim(ownerA)
    clearShellConnectorReturnClaim(ownerB)
    await disposeBridgePortPair(hostA)
    await disposeBridgePortPair(hostB)
  }
})

it('returns to the page Reconnect was pressed on when the host cancels a sign-in shown on the phone', async () => {
  const client = await connected([])
  await startLinear(client)
  await answer(client, 'browser.tabCreate', { browserPageId: 'page-1' })
  const from: ConnectorPage = { kind: 'github', installationId: '1' }
  act(() => {
    trips!.showSignIn!({ kind: 'github-setup', from, signIn: true })
    trips!.shown.current = null
  })
  await answer(client, 'bots.connect.wait', {
    state: 'done',
    result: { ok: false, error: 'cancelled' }
  })
  expect(reopened).toEqual([from])
})
