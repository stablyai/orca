import { afterEach, describe, expect, it } from 'vitest'
import { BROWSER_CLIENT_HOST_REQUEST_CAPABILITY } from '../../../shared/browser/client-hosting/browser-client-host-request-protocol'
import {
  DESKTOP_BROWSER_BRIDGE_AMBIGUOUS_CODE,
  DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE,
  DESKTOP_BROWSER_BRIDGE_UNROUTED_CODE,
  type DesktopBrowserBridgeEvent
} from '../../../shared/browser/client-hosting/desktop-browser-bridge-protocol'
import { BROWSER_EXPECT_URL_UNSUPPORTED_CODE } from '../../../shared/browser/client-hosting/browser-expected-url'
import { runWithActiveRpcCaller } from '../rpc/callers/active-call'
import { desktopBrowserBridgePeerKey } from './desktop-browser-bridge-host-state'
import {
  DesktopBrowserBridgeRegistry,
  getDesktopBrowserBridgeRegistry,
  setDesktopBrowserBridgeHostEnabled
} from './desktop-browser-bridge-registry'
import {
  captureDesktopBrowserBridgeSessionCreatePin,
  desktopBrowserBridgeRequesterPeerKey,
  noteDesktopBrowserBridgeInputRequester,
  noteDesktopBrowserBridgeRequesterFromActiveCall
} from './desktop-browser-bridge-requester'
import { routeDesktopBrowserBridgeRpc } from './desktop-browser-bridge-route'

afterEach(() => setDesktopBrowserBridgeHostEnabled(false))

const WT = { worktree: 'wt-1' }
type BridgeRequester = { agentSessionId?: string; terminalHandle?: string }

function createBridgeHarness(registry = new DesktopBrowserBridgeRegistry()) {
  const routed: { pairedDeviceId: string; connectionId: string; peerKey: string }[] = []
  const attach = (
    pairedDeviceId: string,
    connectionId: string,
    opts: {
      peerKey?: string
      declaredPeerKey?: string | (() => string | undefined)
      peerKeyMatchesInstanceId?: boolean
      enforcesExpectUrl?: boolean
      respond?: (method: string) => unknown
    } = {}
  ) => {
    const peerKey = opts.peerKey ?? pairedDeviceId
    const caller = { pairedDeviceId, connectionId }
    const matchesInstanceId = opts.peerKeyMatchesInstanceId ?? true
    const handle = registry.attach({
      ...caller,
      peerKey,
      peerKeyMatchesInstanceId: opts.peerKeyMatchesInstanceId,
      ...(opts.declaredPeerKey !== undefined
        ? {
            resolvePeer: () => {
              const declaredPeerKey =
                typeof opts.declaredPeerKey === 'function'
                  ? opts.declaredPeerKey()
                  : opts.declaredPeerKey
              return {
                peerKey,
                ...(declaredPeerKey ? { declaredPeerKey } : {}),
                matchesInstanceId
              }
            }
          }
        : {}),
      enforcesExpectUrl: opts.enforcesExpectUrl,
      capabilities: [],
      emit(event) {
        if (event.type !== 'request') {
          return
        }
        routed.push({ ...caller, peerKey })
        registry.settle(caller, {
          attachmentId: handle.attachmentId,
          requestId: event.requestId,
          ok: true,
          result: opts.respond ? opts.respond(event.method) : connectionId
        })
      }
    })
    return handle
  }
  const route = (
    method: string,
    params: Record<string, unknown> = {},
    requester?: BridgeRequester
  ) =>
    routeDesktopBrowserBridgeRpc({
      method,
      params,
      caller: { kind: 'local-cli' },
      requester,
      hostEnabled: true,
      registry,
      localBrowserAvailable: false,
      resolveWorkspace: async (id) => ({ id })
    })
  const snap = (params: Record<string, unknown> = WT, requester?: BridgeRequester) =>
    route('browser.snapshot', params, requester)
  const ok = (p: Promise<unknown>, result: unknown) =>
    expect(p).resolves.toEqual({ handled: true, result })
  const fails = (p: Promise<unknown>, code: string) => expect(p).rejects.toMatchObject({ code })
  return { registry, routed, attach, route, snap, ok, fails }
}

describe('routeDesktopBrowserBridgeRpc browser.wait', () => {
  it('refuses a pause longer than the forward deadline instead of leaving the desktop page busy', async () => {
    const events: DesktopBrowserBridgeEvent[] = []
    const registry = new DesktopBrowserBridgeRegistry()
    registry.attach({
      connectionId: 'connection-1',
      pairedDeviceId: 'device-1',
      capabilities: [],
      emit: (event) => events.push(event)
    })
    await expect(
      routeDesktopBrowserBridgeRpc({
        method: 'browser.wait',
        params: { timeout: 600_000 },
        caller: { kind: 'local-cli' },
        hostEnabled: true,
        registry,
        localBrowserAvailable: false,
        resolveWorkspace: async (selector) => ({ id: selector })
      })
    ).rejects.toMatchObject({ code: 'invalid_argument' })
    expect(events).toEqual([])
  })
})

describe('routeDesktopBrowserBridgeRpc multi-desktop routing', () => {
  it('separates desktops sharing one pairedDeviceId while routing single-desktop reconnect overlaps', async () => {
    const { registry, routed, attach, route, snap, ok, fails } = createBridgeHarness()
    const peerA = desktopBrowserBridgePeerKey('shared-row', 'inst-a')
    const peerB = desktopBrowserBridgePeerKey('shared-row', 'inst-b')
    const first = attach('shared-row', 'conn-a1', { peerKey: peerA })
    await ok(snap(), 'conn-a1')
    const reconnected = attach('shared-row', 'conn-a2', { peerKey: peerA })
    await ok(snap(), 'conn-a2')
    reconnected.detach()
    await ok(snap(), 'conn-a1')

    const second = attach('shared-row', 'conn-b1', { peerKey: peerB })
    await fails(snap(), DESKTOP_BROWSER_BRIDGE_AMBIGUOUS_CODE)
    registry.routing.setRequester({ kind: 'session', id: 'chat-a' }, peerA)
    // Bare row pin from a legacy stream must not downgrade a qualified installation pin on the same row.
    registry.routing.setRequester({ kind: 'session', id: 'chat-a' }, 'shared-row')
    await ok(snap(WT, { agentSessionId: 'chat-a' }), 'conn-a1')
    registry.routing.setRequester({ kind: 'session', id: 'chat-legacy' }, 'shared-row')
    await fails(snap(WT, { agentSessionId: 'chat-legacy' }), DESKTOP_BROWSER_BRIDGE_AMBIGUOUS_CODE)
    // Older desktop (random bridgeClientId, peerKeyMatchesInstanceId=false) keeps --page workflows working,
    // while a detached known installation never falls back to it.
    const oldDesktop = attach('shared-row', 'conn-old', {
      peerKey: desktopBrowserBridgePeerKey('shared-row', 'random-launch'),
      peerKeyMatchesInstanceId: false,
      respond: (m) => (m === 'browser.tabCreate' ? { browserPageId: 'page-old' } : 'conn-old')
    })
    const chatOld = { agentSessionId: 'chat-old' }
    registry.routing.setRequester(
      { kind: 'session', id: 'chat-old' },
      desktopBrowserBridgePeerKey('shared-row', 'inst-old')
    )
    await ok(route('browser.tabCreate', { ...WT, url: 'https://example.com' }, chatOld), {
      browserPageId: 'page-old'
    })
    await ok(snap({ page: 'page-old' }, chatOld), 'conn-old')
    // Page-only follow-up stays pinned to the owning legacy attachment even with newer same-row desktops attached.
    await ok(snap({ page: 'page-old' }), 'conn-old')
    await fails(
      snap({ page: 'page-old' }, { agentSessionId: 'chat-a' }),
      DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE
    )
    await ok(snap(WT, { agentSessionId: 'chat-a' }), 'conn-a1')
    first.detach()
    await fails(snap(WT, { agentSessionId: 'chat-a' }), DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE)
    oldDesktop.detach()
    // Disconnecting the owning legacy attachment refuses instead of failing over to another same-row desktop.
    await fails(snap({ page: 'page-old' }), DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE)
    second.detach()
    expect(routed.map((e) => e.connectionId)).toEqual([
      'conn-a1',
      'conn-a2',
      'conn-a1',
      'conn-a1',
      'conn-old',
      'conn-old',
      'conn-old',
      'conn-a1'
    ])
  })

  it('pins session, terminal, and page workflows across attach, switch, tabCurrent, tabClose, and disconnect', async () => {
    const { registry, routed, attach, route, snap, ok, fails } = createBridgeHarness()
    const peerA = desktopBrowserBridgePeerKey('row-a', 'inst-a')
    const termA = { terminalHandle: 'term-a' }
    const first = attach('row-a', 'conn-a', {
      peerKey: peerA,
      respond: (m) =>
        m === 'browser.tabCreate'
          ? { browserPageId: 'page-a', unifiedTabId: 'tab-a' }
          : m === 'browser.tabCurrent'
            ? { tab: { browserPageId: 'cur-a' } }
            : m === 'browser.tabClose'
              ? { closed: true, browserPageId: 'page-a', unifiedTabId: 'tab-a' }
              : 'desktop-a'
    })
    registry.routing.setRequester({ kind: 'terminal', id: 'term-a' }, peerA)
    registry.routing.setRequester({ kind: 'session', id: 'chat-b' }, 'desktop-b')
    await ok(
      route('browser.tabCreate', { ...WT, url: 'https://example.com', page: 'ignored' }, termA),
      {
        browserPageId: 'page-a',
        unifiedTabId: 'tab-a'
      }
    )
    await route('browser.tabCurrent', WT, termA)

    const second = attach('desktop-b', 'conn-b', { respond: () => 'desktop-b' })
    await fails(snap({ page: 'ignored' }), DESKTOP_BROWSER_BRIDGE_AMBIGUOUS_CODE)
    for (const [params, req, expected] of [
      [WT, termA, 'desktop-a'],
      [WT, { agentSessionId: 'chat-b' }, 'desktop-b'],
      [{ page: 'page-a' }, undefined, 'desktop-a'],
      [{ page: 'tab-a' }, undefined, 'desktop-a'],
      [{ page: 'cur-a' }, undefined, 'desktop-a']
    ] as const) {
      await ok(snap(params, req), expected)
    }

    // Switching desktop refuses stale cross-desktop --page; closing tab clears both aliases.
    registry.routing.setRequester({ kind: 'terminal', id: 'term-a' }, 'desktop-b')
    await fails(snap({ page: 'page-a' }, termA), DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE)
    await ok(snap(WT, termA), 'desktop-b')
    await route('browser.tabClose', { page: 'page-a' })
    await fails(snap({ page: 'tab-a' }), DESKTOP_BROWSER_BRIDGE_AMBIGUOUS_CODE)

    // Disconnect/unrouted refuse without failover; zero-attachment does not leak desktop-b's unrouted reason.
    first.detach()
    await fails(snap({ page: 'cur-a' }), DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE)
    registry.setUnroutedReason('conn-a-ctrl', 'host', peerA)
    await fails(snap({ page: 'cur-a' }), DESKTOP_BROWSER_BRIDGE_UNROUTED_CODE)
    registry.setUnroutedReason('conn-a-ctrl', null)
    let unroutedInst: string | undefined
    registry.setUnroutedReason('conn-b-ctrl', 'host', () =>
      desktopBrowserBridgePeerKey('row-a', unroutedInst)
    )
    unroutedInst = 'inst-b'
    second.detach()
    await fails(snap({ page: 'cur-a' }), DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE)

    attach('desktop-b', 'conn-b2', { respond: () => 'desktop-b' })
    registry.routing.forgetDevice('row-a')
    await ok(snap({ page: 'cur-a' }), 'desktop-b')
    expect(routed.at(-1)?.pairedDeviceId).toBe('desktop-b')
  })

  it('inherits across workers/splits, ignores non-Electron callers, and checks selected desktop capabilities', async () => {
    setDesktopBrowserBridgeHostEnabled(true)
    const runtime = { getRuntimeId: () => 'rt-inherit' }
    const { registry, routed, attach, snap, ok, fails } = createBridgeHarness(
      getDesktopBrowserBridgeRegistry(runtime)
    )
    const peerA = desktopBrowserBridgePeerKey('shared-row', 'inst-a')
    const peerB = desktopBrowserBridgePeerKey('shared-row', 'inst-b')
    attach('shared-row', 'conn-a', { peerKey: peerA, enforcesExpectUrl: false })
    attach('shared-row', 'conn-b', { peerKey: peerB, enforcesExpectUrl: true })
    const chat1 = { agentSessionId: 'chat-1' }

    const note = noteDesktopBrowserBridgeRequesterFromActiveCall
    runWithActiveRpcCaller(
      { kind: 'paired-device', deviceId: 'shared-row' },
      () => note(runtime, { kind: 'session', id: 'chat-1' }),
      undefined,
      'inst-a',
      false,
      { peerKey: peerA }
    )
    runWithActiveRpcCaller(
      { kind: 'local-cli' },
      () => note(runtime, { kind: 'terminal', id: 'worker-1' }),
      'chat-1',
      undefined,
      false,
      chat1
    )
    note(runtime, { kind: 'terminal', id: 'split-1' }, { fallbackParentTerminalHandle: 'worker-1' })
    // A late creator pin or create replay/refusal must not overwrite a newer input pin.
    noteDesktopBrowserBridgeInputRequester(runtime, { kind: 'terminal', id: 'late-1' }, peerB)
    noteDesktopBrowserBridgeInputRequester(runtime, { kind: 'session', id: 'replayed-1' }, peerB)
    await runWithActiveRpcCaller(
      { kind: 'paired-device', deviceId: 'shared-row' },
      async () => {
        note(runtime, { kind: 'terminal', id: 'late-1' })
        const pinCreate = captureDesktopBrowserBridgeSessionCreatePin(runtime, 'unconfirmed-1')
        await pinCreate(
          Promise.resolve({ ok: true, replayed: true, value: { sessionId: 'replayed-1' } })
        )
        await pinCreate(Promise.resolve({ ok: false }))
        await pinCreate(
          Promise.resolve({ ok: false, refusal: { details: { reason: 'tabUnconfirmed' } } })
        )
        await pinCreate(
          Promise.resolve({ ok: true, replayed: false, value: { sessionId: 'fresh-1' } })
        )
      },
      undefined,
      'inst-a',
      false,
      { peerKey: peerA }
    )
    expect(registry.routing.pinnedPeerFor({ terminalHandle: 'late-1' })).toBe(peerB)
    expect(registry.routing.pinnedPeerFor({ agentSessionId: 'replayed-1' })).toBe(peerB)
    expect(registry.routing.pinnedPeerFor({ agentSessionId: 'unconfirmed-1' })).toBe(peerA)
    expect(registry.routing.pinnedPeerFor({ agentSessionId: 'fresh-1' })).toBe(peerA)

    const peer = desktopBrowserBridgeRequesterPeerKey
    const caps = [BROWSER_CLIENT_HOST_REQUEST_CAPABILITY]
    const asRt = (extra: Parameters<typeof peer>[0]) =>
      peer({
        clientKind: 'runtime',
        pairedDeviceId: 'shared-row',
        clientCapabilities: caps,
        ...extra
      })
    for (const bad of [
      asRt({ clientCapabilities: [] }),
      asRt({ callerScope: { kind: 'runtime-paired', grants: [], browser: true } }),
      asRt({ pairedDeviceParentId: 'shared-row' }),
      asRt({
        callerScope: {
          kind: 'bot-share',
          botId: 'b',
          accountId: 'a',
          viewedBy: { accountId: 'acc' }
        }
      }),
      peer({ clientKind: 'mobile', pairedDeviceId: 'p', clientCapabilities: caps })
    ]) {
      expect(bad).toBeUndefined()
      noteDesktopBrowserBridgeInputRequester(runtime, { kind: 'session', id: 'chat-1' }, bad)
    }
    expect(
      asRt({
        callerScope: { kind: 'runtime-paired', grants: [] },
        deviceSelf: { clientInstanceId: () => 'inst-a' }
      })
    ).toBe(peerA)

    registry.routing.setRequester({ kind: 'session', id: 'chat-b' }, peerB)
    await ok(snap(WT, { terminalHandle: 'worker-1' }), 'conn-a')
    await ok(snap(WT, { terminalHandle: 'split-1' }), 'conn-a')
    const expectUrl = { ...WT, expectUrl: 'https://example.com' }
    await fails(snap(expectUrl, chat1), BROWSER_EXPECT_URL_UNSUPPORTED_CODE)
    await ok(snap(expectUrl, { agentSessionId: 'chat-b' }), 'conn-b')
    expect(routed.map((e) => e.peerKey)).toEqual([peerA, peerA, peerB])
  })

  it('recovers legacy page ownership across reconnect, relaunch, and upgrade without failing over to sibling desktops', async () => {
    const { registry, attach, route, snap, ok, fails } = createBridgeHarness()
    const peerOld = desktopBrowserBridgePeerKey('shared-row', 'inst-old')
    const peerOther = desktopBrowserBridgePeerKey('shared-row', 'inst-b')
    const chatOld = { agentSessionId: 'chat-old' }
    registry.routing.setRequester({ kind: 'session', id: 'chat-old' }, peerOld)

    // Case 1: declared legacy desktop keeps raw-key priority on same-launch reconnect before declare,
    // stays pinned under clone/relaunch overlap, and recovers across relaunch and upgrade.
    let lateDeclared: string | undefined
    const modernSibling = attach('shared-row', 'conn-b', { peerKey: peerOther })
    const legacyDeclared = attach('shared-row', 'conn-old-1', {
      peerKey: desktopBrowserBridgePeerKey('shared-row', 'random-1'),
      declaredPeerKey: () => lateDeclared,
      peerKeyMatchesInstanceId: false,
      respond: (m) => (m === 'browser.tabCreate' ? { browserPageId: 'page-decl' } : 'conn-old-1')
    })
    await ok(route('browser.tabCreate', { ...WT, url: 'https://example.com' }, chatOld), {
      browserPageId: 'page-decl'
    })
    lateDeclared = peerOld
    // Same-launch reconnect before declare: detach promotes late declaration, raw key keeps routing, clone cannot hijack.
    const sameLaunchReconnect = attach('shared-row', 'conn-old-1b', {
      peerKey: desktopBrowserBridgePeerKey('shared-row', 'random-1'),
      peerKeyMatchesInstanceId: false
    })
    legacyDeclared.detach()
    await ok(snap({ page: 'page-decl' }), 'conn-old-1b')
    const clone = attach('shared-row', 'conn-clone', {
      peerKey: desktopBrowserBridgePeerKey('shared-row', 'random-clone'),
      declaredPeerKey: peerOld,
      peerKeyMatchesInstanceId: false
    })
    await ok(snap({ page: 'page-decl' }), 'conn-old-1b')
    clone.detach()
    sameLaunchReconnect.detach()
    await fails(snap({ page: 'page-decl' }), DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE)
    const legacyRelaunched = attach('shared-row', 'conn-old-2', {
      peerKey: desktopBrowserBridgePeerKey('shared-row', 'random-2'),
      declaredPeerKey: peerOld,
      peerKeyMatchesInstanceId: false
    })
    const upgraded = attach('shared-row', 'conn-old-3', { peerKey: peerOld })
    // Relaunch-to-upgrade overlap on one declared installation resolves to the latest socket.
    await ok(snap({ page: 'page-decl' }, chatOld), 'conn-old-3')
    legacyRelaunched.detach()
    await ok(snap({ page: 'page-decl' }), 'conn-old-3')
    upgraded.detach()

    // Case 2: undeclared legacy desktop never fails over to an already-seen sibling (even after sibling reconnect),
    // blocks another desktop's session after same-launch reconnect, respects bare-row unrouted status on page-only
    // calls, and recovers across undeclared relaunch, declared relaunch, and direct upgrade.
    const chatUnd = { agentSessionId: 'chat-und' }
    const peerUnd = desktopBrowserBridgePeerKey('shared-row', 'inst-und')
    registry.routing.setRequester({ kind: 'session', id: 'chat-und' }, peerUnd)
    let undCreateCount = 0
    const undeclared = attach('shared-row', 'conn-und-1', {
      peerKey: desktopBrowserBridgePeerKey('shared-row', 'random-und-1'),
      peerKeyMatchesInstanceId: false,
      respond: (m) =>
        m === 'browser.tabCreate'
          ? { browserPageId: ++undCreateCount === 1 ? 'page-und' : 'page-und-upg' }
          : 'conn-und-1'
    })
    await ok(route('browser.tabCreate', { ...WT, url: 'https://example.com' }, chatUnd), {
      browserPageId: 'page-und'
    })
    await ok(route('browser.tabCreate', { ...WT, url: 'https://example.com' }, chatUnd), {
      browserPageId: 'page-und-upg'
    })
    // Same-launch detach + reconnect and overlapping-socket detach keep live pages closed to new modern sessions.
    undeclared.detach()
    const undeclaredReconnected = attach('shared-row', 'conn-und-1b', {
      peerKey: desktopBrowserBridgePeerKey('shared-row', 'random-und-1'),
      peerKeyMatchesInstanceId: false
    })
    const undeclaredOverlap = attach('shared-row', 'conn-und-1c', {
      peerKey: desktopBrowserBridgePeerKey('shared-row', 'random-und-1'),
      peerKeyMatchesInstanceId: false
    })
    undeclaredReconnected.detach()
    const lateModern = attach('shared-row', 'conn-late-modern', {
      peerKey: desktopBrowserBridgePeerKey('shared-row', 'inst-late')
    })
    registry.routing.setRequester(
      { kind: 'session', id: 'chat-late' },
      desktopBrowserBridgePeerKey('shared-row', 'inst-late')
    )
    await fails(
      snap({ page: 'page-und' }, { agentSessionId: 'chat-late' }),
      DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE
    )
    lateModern.detach()

    const existingSibling = attach('shared-row', 'conn-sib-1', {
      peerKey: desktopBrowserBridgePeerKey('shared-row', 'random-sib'),
      peerKeyMatchesInstanceId: false
    })
    await ok(snap({ page: 'page-und' }), 'conn-und-1c')
    undeclaredOverlap.detach()
    existingSibling.detach()
    const siblingReconnected = attach('shared-row', 'conn-sib-2', {
      peerKey: desktopBrowserBridgePeerKey('shared-row', 'random-sib'),
      peerKeyMatchesInstanceId: false
    })
    await fails(snap({ page: 'page-und' }), DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE)
    const undeclaredRelaunched = attach('shared-row', 'conn-und-2', {
      peerKey: desktopBrowserBridgePeerKey('shared-row', 'random-und-2'),
      peerKeyMatchesInstanceId: false
    })
    registry.setUnroutedReason('conn-und-ctrl', 'host', 'shared-row')
    await fails(snap({ page: 'page-und' }), DESKTOP_BROWSER_BRIDGE_UNROUTED_CODE)
    registry.setUnroutedReason('conn-und-ctrl', 'host', peerUnd)
    await fails(snap({ page: 'page-und' }), DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE)
    registry.setUnroutedReason('conn-und-ctrl', null)
    await ok(snap({ page: 'page-und' }), 'conn-und-2')
    undeclaredRelaunched.detach()
    // Undeclared owner that next launches with a declared id recovers via compatible chat requester.
    const declaredRelaunched = attach('shared-row', 'conn-und-2b', {
      peerKey: desktopBrowserBridgePeerKey('shared-row', 'random-und-2b'),
      declaredPeerKey: peerUnd,
      peerKeyMatchesInstanceId: false
    })
    await ok(snap({ page: 'page-und' }, chatUnd), 'conn-und-2b')
    declaredRelaunched.detach()
    // Undeclared owner (page-und-upg) that upgrades directly to modern recovers via chat requester, not page-only.
    const upgradedUnd = attach('shared-row', 'conn-und-3', { peerKey: peerUnd })
    await fails(snap({ page: 'page-und-upg' }), DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE)
    await ok(snap({ page: 'page-und-upg' }, chatUnd), 'conn-und-3')
    await ok(snap({ page: 'page-und-upg' }), 'conn-und-3')
    upgradedUnd.detach()
    siblingReconnected.detach()
    modernSibling.detach()
  })
})
