import { describe, expect, it } from 'vitest'
import {
  DESKTOP_BROWSER_BRIDGE_AMBIGUOUS_CODE,
  DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE,
  DESKTOP_BROWSER_BRIDGE_UNROUTED_CODE,
  type DesktopBrowserBridgeEvent
} from '../../../shared/browser/client-hosting/desktop-browser-bridge-protocol'
import { desktopBrowserBridgePeerKey } from './desktop-browser-bridge-host-state'
import { DesktopBrowserBridgeRegistry } from './desktop-browser-bridge-registry'
import { routeDesktopBrowserBridgeRpc } from './desktop-browser-bridge-route'

const WT = { worktree: 'wt-1' }
type BridgeRequester = { agentSessionId?: string; terminalHandle?: string }

function createBridgeHarness(registry = new DesktopBrowserBridgeRegistry()) {
  const routed: { pairedDeviceId: string; connectionId: string; peerKey: string }[] = []
  const attach = (
    pairedDeviceId: string,
    connectionId: string,
    opts: {
      peerKey?: string
      peerKeyMatchesInstanceId?: boolean
      enforcesExpectUrl?: boolean
      respond?: (method: string) => unknown
    } = {}
  ) => {
    const peerKey = opts.peerKey ?? pairedDeviceId
    const caller = { pairedDeviceId, connectionId }
    const handle = registry.attach({
      ...caller,
      peerKey,
      peerKeyMatchesInstanceId: opts.peerKeyMatchesInstanceId,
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
})
