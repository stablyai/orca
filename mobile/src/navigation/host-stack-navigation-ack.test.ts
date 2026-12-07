import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BRIDGE_OPEN_ROUTE_PARAM,
  BRIDGE_PANE_TARGET_APPLIED_NOTIFY,
  routeParamClearFrame,
  type BridgePaneTargetApplied
} from '../mobile-web-shell/bridge/page-lifecycle/bridge-route-update'
import { readBridgeClientMessage } from '../mobile-web-shell/bridge/protocol/bridge-envelope'
import {
  BRIDGE_PANE_TARGET_ACK_GRANT,
  BRIDGE_PROTOCOL_VERSION,
  BRIDGE_SHELL_GRANTS
} from '../mobile-web-shell/bridge/protocol/bridge-frame-fields'
import type { BridgeInitRoute } from '../mobile-web-shell/bridge/protocol/bridge-init-route'
import { createBridgeNotifyForwarder } from '../mobile-web-shell/host-streams/bridge-host-notify'
import { usePageOpenTarget } from '../mobile-web-shell/routing/page-open-target'
import type { MobileWebShellSessionState } from '../mobile-web-shell/session/mobile-web-shell-session-contract'
import {
  SESSION_PANE_CANCELLED_INTENT_PARAM,
  SESSION_PANE_INTENT_PARAM
} from '../session/session-pane-intent'
import { MOBILE_WEB_PAGE_VERSION_ACKNOWLEDGES_PANE_TARGET } from '../transport/web-bundle/mobile-web-bundle-compat'
import { executeMobileClientFocusRequest } from '../terminal/links/mobile-terminal-focus-execution'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { openWhenHostStackCommits } from './host-stack-deferred-mount'
import {
  coordinateHostStackNavigation,
  HOST_SESSION_ROUTE,
  hostStackRouteHref,
  navigateToHostStackRoute,
  type HostStackNavigationOptions,
  type HostStackNavigationState,
  type HostStackRootNavigation,
  type HostStackRouter,
  type HostStackRouteTarget,
  type PendingHostStackNavigation
} from './host-stack-navigation'
import {
  acknowledgeHostStackTargetPaneApplied,
  failHostStackTargetForRoute,
  isHostStackOpenCancelled,
  isHostStackPaneCancelled,
  resetHostStackTargetAcknowledgementsForTest,
  sessionOpenHref
} from './host-stack-target-acknowledgement'

function makeSessionTarget(
  hostId: string,
  worktreeId: string,
  paneKey: string,
  paneIntent?: string
): HostStackRouteTarget {
  return {
    name: HOST_SESSION_ROUTE,
    params: {
      hostId,
      worktreeId,
      paneKey,
      ...(paneIntent ? { [SESSION_PANE_INTENT_PARAM]: paneIntent } : {})
    }
  }
}

function makeFakeNavigation(initialState: HostStackNavigationState) {
  let state = initialState
  const listeners = new Set<() => void>()
  const dispatch = vi.fn()
  const navigation: HostStackRootNavigation = {
    addListener: (_event, listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    dispatch,
    getState: () => state
  }
  const router: HostStackRouter = { push: vi.fn(), replace: vi.fn() }
  return {
    navigation,
    router,
    dispatch,
    listenerCount: () => listeners.size,
    emitState: (nextState: HostStackNavigationState) => {
      state = nextState
      for (const listener of listeners) {
        listener()
      }
    }
  }
}

function mountedHostIndexState(hostId: string): HostStackNavigationState {
  return {
    key: 'root',
    index: 1,
    routes: [
      { key: 'home-1', name: 'index' },
      {
        key: 'h-1',
        name: 'h',
        state: {
          key: `host-stack-${hostId}`,
          index: 0,
          routes: [{ key: `host-index-${hostId}`, name: '[hostId]/index', params: { hostId } }]
        }
      }
    ]
  }
}

function mountedSessionState(
  hostId: string,
  worktreeId: string,
  extraParams: Record<string, string> = {}
): HostStackNavigationState {
  return {
    key: 'root',
    index: 1,
    routes: [
      { key: 'home-1', name: 'index' },
      {
        key: 'h-1',
        name: 'h',
        state: {
          key: `host-stack-${hostId}`,
          index: 1,
          routes: [
            { key: `host-index-${hostId}`, name: '[hostId]/index', params: { hostId } },
            {
              key: `session-${worktreeId}`,
              name: HOST_SESSION_ROUTE,
              params: { hostId, worktreeId, ...extraParams }
            }
          ]
        }
      }
    ]
  }
}

function connectedClient(): RpcClient {
  return {
    sendRequest: async () => ({
      id: 'fake',
      ok: false,
      error: { code: 'not_implemented', message: 'fake' }
    }),
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: () => {},
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
}

const READY_SESSION: MobileWebShellSessionState = {
  kind: 'ready',
  sessionId: 'sess-1',
  buildId: 'build-1',
  generationDirectory: '/tmp/gen',
  compat: {
    schemaVersion: 1,
    runtimeProtocolVersion: 1,
    minCompatibleRuntimeProtocolVersion: 1,
    pageVersion: MOBILE_WEB_PAGE_VERSION_ACKNOWLEDGES_PANE_TARGET
  }
} as MobileWebShellSessionState

const LEGACY_READY_SESSION: MobileWebShellSessionState = {
  kind: 'ready',
  sessionId: 'sess-legacy',
  buildId: 'build-legacy',
  generationDirectory: '/tmp/gen-legacy',
  compat: {
    schemaVersion: 1,
    runtimeProtocolVersion: 1,
    minCompatibleRuntimeProtocolVersion: 1,
    pageVersion: MOBILE_WEB_PAGE_VERSION_ACKNOWLEDGES_PANE_TARGET - 1
  }
} as MobileWebShellSessionState

const FAILED_SESSION: MobileWebShellSessionState = {
  kind: 'failed',
  reason: 'document-load-failed'
} as MobileWebShellSessionState

describe('host-stack target acknowledgement and request expiry', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    resetHostStackTargetAcknowledgementsForTest()
  })

  it('requires explicit pane selection acknowledgement with matching intent and ignores route-param clears', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)

    const coldNav = makeFakeNavigation({
      key: 'root',
      index: 0,
      routes: [{ key: 'home-1', name: 'index' }]
    })
    const target1 = makeSessionTarget('host-b', 'wt-1', 'tab-1:leaf-1', 'intent-1')
    const openHref1 = sessionOpenHref(target1)!
    const cold = coordinateHostStackNavigation(
      null,
      coldNav.navigation,
      coldNav.router,
      'host-b',
      target1,
      true
    )
    let coldResolved: boolean | null = null
    void cold.outcome.then((value) => {
      coldResolved = value
    })
    coldNav.emitState(mountedHostIndexState('host-b'))
    await Promise.resolve()
    expect(coldResolved).toBeNull()

    // Clearing `open` on receipt via usePageOpenTarget must NOT resolve the waiter.
    let latestHook!: ReturnType<typeof usePageOpenTarget>
    const clearedParams: { param: string; value: string; intent?: string }[] = []
    function Harness(props: { route: BridgeInitRoute; session: MobileWebShellSessionState }) {
      latestHook = usePageOpenTarget({
        hostId: 'host-b',
        route: props.route,
        session: props.session,
        isFocused: () => true,
        openNatively: vi.fn(),
        onRouteParamClear: (param, value, intent) => clearedParams.push({ param, value, intent })
      })
      return null
    }
    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        createElement(Harness, {
          route: { pathname: '/h/host-b', params: { [BRIDGE_OPEN_ROUTE_PARAM]: openHref1 } },
          session: READY_SESSION
        })
      )
    })
    act(() => {
      latestHook.onBridgeRouteParamClear(BRIDGE_OPEN_ROUTE_PARAM, openHref1)
    })
    await Promise.resolve()
    expect(clearedParams).toEqual([
      { param: BRIDGE_OPEN_ROUTE_PARAM, value: openHref1, intent: undefined }
    ])
    expect(coldResolved).toBeNull()

    // Mismatched intent pane acknowledgement does not settle the waiter.
    act(() => {
      latestHook.onBridgePaneTargetApplied({
        worktreeId: 'wt-1',
        paneKey: 'tab-1:leaf-1',
        paneIntent: 'intent-other'
      })
    })
    await Promise.resolve()
    expect(coldResolved).toBeNull()

    // Matching pane selection acknowledgement settles the waiter true.
    act(() => {
      latestHook.onBridgePaneTargetApplied({
        worktreeId: 'wt-1',
        paneKey: 'tab-1:leaf-1',
        paneIntent: 'intent-1'
      })
    })
    await expect(cold.outcome).resolves.toBe(true)

    // Two same-pane requests with different intents: stale clear from request 1 must not clear request 2 or settle it.
    clearedParams.length = 0
    const sessionNav = makeFakeNavigation(mountedSessionState('host-b', 'wt-1'))
    const firstPane = coordinateHostStackNavigation(
      null,
      sessionNav.navigation,
      sessionNav.router,
      'host-b',
      makeSessionTarget('host-b', 'wt-1', 'tab-1:leaf-1', 'intent-a'),
      true
    )
    let secondPane!: PendingHostStackNavigation
    act(() => {
      secondPane = coordinateHostStackNavigation(
        firstPane,
        sessionNav.navigation,
        sessionNav.router,
        'host-b',
        makeSessionTarget('host-b', 'wt-1', 'tab-1:leaf-1', 'intent-b'),
        true
      )
    })
    await expect(firstPane.outcome).resolves.toBe(false)
    let secondResolved: boolean | null = null
    void secondPane.outcome.then((value) => {
      secondResolved = value
    })
    act(() => {
      renderer.update(
        createElement(Harness, {
          route: {
            pathname: '/h/host-b/session/wt-1',
            params: { paneKey: 'tab-1:leaf-1', [SESSION_PANE_INTENT_PARAM]: 'intent-b' }
          },
          session: READY_SESSION
        })
      )
    })
    // In-flight clear from request 1 (intent-a) must be ignored while intent-b is held.
    act(() => {
      latestHook.onBridgeRouteParamClear('paneKey', 'tab-1:leaf-1', 'intent-a')
    })
    expect(clearedParams).toEqual([])
    expect(secondResolved).toBeNull()
    // Clear from request 2 (intent-b) clears the route param, but still waits for pane selection.
    act(() => {
      latestHook.onBridgeRouteParamClear('paneKey', 'tab-1:leaf-1', 'intent-b')
    })
    expect(clearedParams).toEqual([{ param: 'paneKey', value: 'tab-1:leaf-1', intent: 'intent-b' }])
    await Promise.resolve()
    expect(secondResolved).toBeNull()
    // In-flight pane-applied from intent-a must not settle intent-b.
    act(() => {
      latestHook.onBridgePaneTargetApplied({
        worktreeId: 'wt-1',
        paneKey: 'tab-1:leaf-1',
        paneIntent: 'intent-a'
      })
    })
    await Promise.resolve()
    expect(secondResolved).toBeNull()
    // Pane-applied from intent-b settles request 2.
    act(() => {
      latestHook.onBridgePaneTargetApplied({
        worktreeId: 'wt-1',
        paneKey: 'tab-1:leaf-1',
        paneIntent: 'intent-b'
      })
    })
    await expect(secondPane.outcome).resolves.toBe(true)
    act(() => {
      renderer.unmount()
    })
  })

  it('marks shell-unavailable targets cancelled, clears expired direct-session paneKey, and allows retries or newer requests', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(2_000)

    // Minor 5: shell unavailability marks `open` href cancelled so later recovery cannot apply it, while a new request clears the mark.
    const failedTarget = makeSessionTarget('host-b', 'wt-fail', 'tab-1:leaf-1', 'intent-fail')
    const failedHref = sessionOpenHref(failedTarget)!
    const mountedNav = makeFakeNavigation(mountedHostIndexState('host-b'))
    const failedReq = coordinateHostStackNavigation(
      null,
      mountedNav.navigation,
      mountedNav.router,
      'host-b',
      failedTarget,
      true
    )
    let latestHook!: ReturnType<typeof usePageOpenTarget>
    const clearedParams: { param: string; value: string; intent?: string }[] = []
    function Harness(props: { route: BridgeInitRoute; session: MobileWebShellSessionState }) {
      latestHook = usePageOpenTarget({
        hostId: 'host-b',
        route: props.route,
        session: props.session,
        isFocused: () => true,
        openNatively: vi.fn(),
        onRouteParamClear: (param, value, intent) => clearedParams.push({ param, value, intent })
      })
      return null
    }
    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        createElement(Harness, {
          route: { pathname: '/h/host-b', params: { [BRIDGE_OPEN_ROUTE_PARAM]: failedHref } },
          session: FAILED_SESSION
        })
      )
    })
    await expect(failedReq.outcome).resolves.toBe(false)
    expect(isHostStackOpenCancelled('host-b', failedHref)).toBe(true)
    expect(latestHook.pageRoute.params?.[BRIDGE_OPEN_ROUTE_PARAM]).toBeUndefined()
    expect(clearedParams).toContainEqual({
      param: BRIDGE_OPEN_ROUTE_PARAM,
      value: failedHref,
      intent: undefined
    })

    // Deliberate retry for the same href after shell recovery clears the cancelled mark.
    let retryReq!: PendingHostStackNavigation
    act(() => {
      renderer.update(
        createElement(Harness, {
          route: { pathname: '/h/host-b', params: { [BRIDGE_OPEN_ROUTE_PARAM]: failedHref } },
          session: READY_SESSION
        })
      )
      retryReq = coordinateHostStackNavigation(
        null,
        mountedNav.navigation,
        mountedNav.router,
        'host-b',
        failedTarget,
        true
      )
    })
    expect(isHostStackOpenCancelled('host-b', failedHref)).toBe(false)
    expect(latestHook.pageRoute.params?.[BRIDGE_OPEN_ROUTE_PARAM]).toBe(failedHref)
    expect(latestHook.pageRoute.params?.[SESSION_PANE_CANCELLED_INTENT_PARAM]).toBeUndefined()
    acknowledgeHostStackTargetPaneApplied({
      hostId: 'host-b',
      worktreeId: 'wt-fail',
      paneKey: 'tab-1:leaf-1',
      paneIntent: 'intent-fail'
    })
    await expect(retryReq.outcome).resolves.toBe(true)

    // Minor 4: direct-session `paneKey` expiry clears route param, strips it from pageRoute, and keeps newer pane requests working.
    clearedParams.length = 0
    const sessionNav = makeFakeNavigation(
      mountedSessionState('host-b', 'wt-1', {
        paneKey: 'tab-1:leaf-1',
        [SESSION_PANE_INTENT_PARAM]: 'intent-exp'
      })
    )
    const expiredPane = coordinateHostStackNavigation(
      null,
      sessionNav.navigation,
      sessionNav.router,
      'host-b',
      makeSessionTarget('host-b', 'wt-1', 'tab-1:leaf-1', 'intent-exp'),
      true,
      { deadline: Date.now() + 150 }
    )
    const expiredRoute: BridgeInitRoute = {
      pathname: '/h/host-b/session/wt-1',
      params: { paneKey: 'tab-1:leaf-1', [SESSION_PANE_INTENT_PARAM]: 'intent-exp' }
    }
    act(() => {
      renderer.update(createElement(Harness, { route: expiredRoute, session: READY_SESSION }))
    })
    expect(latestHook.pageRoute.params?.paneKey).toBe('tab-1:leaf-1')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(150)
    })
    await expect(expiredPane.outcome).resolves.toBe(false)
    expect(isHostStackPaneCancelled({ hostId: 'host-b', route: expiredRoute })).toBe(true)
    expect(latestHook.pageRoute.params?.paneKey).toBeUndefined()
    expect(latestHook.pageRoute.params?.[SESSION_PANE_CANCELLED_INTENT_PARAM]).toBe('intent-exp')
    expect(clearedParams).toContainEqual({
      param: 'paneKey',
      value: 'tab-1:leaf-1',
      intent: 'intent-exp'
    })
    expect(sessionNav.dispatch).toHaveBeenCalledWith({
      type: 'SET_PARAMS',
      target: 'host-stack-host-b',
      source: 'session-wt-1',
      payload: { params: { paneKey: '' } }
    })

    // Newer pane request for the same paneKey with a fresh intent works normally.
    const newerRoute: BridgeInitRoute = {
      pathname: '/h/host-b/session/wt-1',
      params: { paneKey: 'tab-1:leaf-1', [SESSION_PANE_INTENT_PARAM]: 'intent-new' }
    }
    const newerPane = coordinateHostStackNavigation(
      null,
      sessionNav.navigation,
      sessionNav.router,
      'host-b',
      makeSessionTarget('host-b', 'wt-1', 'tab-1:leaf-1', 'intent-new'),
      true,
      { deadline: Date.now() + 500 }
    )
    act(() => {
      renderer.update(createElement(Harness, { route: newerRoute, session: READY_SESSION }))
    })
    expect(latestHook.pageRoute.params?.paneKey).toBe('tab-1:leaf-1')
    expect(latestHook.pageRoute.params?.[SESSION_PANE_CANCELLED_INTENT_PARAM]).toBeUndefined()
    acknowledgeHostStackTargetPaneApplied({
      hostId: 'host-b',
      worktreeId: 'wt-1',
      paneKey: 'tab-1:leaf-1',
      paneIntent: 'intent-new'
    })
    await expect(newerPane.outcome).resolves.toBe(true)

    // Shell unavailability after `open` was already cleared still fails the pending pane-selection waiter immediately.
    const clearedOpenTarget = makeSessionTarget('host-b', 'wt-mid', 'tab-1:leaf-1', 'intent-mid')
    const midReq = coordinateHostStackNavigation(
      null,
      mountedNav.navigation,
      mountedNav.router,
      'host-b',
      clearedOpenTarget,
      true
    )
    act(() => {
      failHostStackTargetForRoute({
        hostId: 'host-b',
        route: { pathname: '/h/host-b', params: {} }
      })
    })
    await expect(midReq.outcome).resolves.toBe(false)
    act(() => {
      renderer.unmount()
    })
  })

  it('prevents synchronous expiry ReferenceError during deferred-mount initialization and retargeting', async () => {
    // Minor 6: deadline passes between navigateToHostStackRoute's initial expiry check and armHostStackRequestExpiry.
    let now = 10_000
    vi.spyOn(Date, 'now').mockImplementation(() => {
      const current = now
      now += 10
      return current
    })
    const fakeNav = makeFakeNavigation({
      key: 'root',
      index: 0,
      routes: [{ key: 'home-1', name: 'index' }]
    })
    const target = makeSessionTarget('host-sync', 'wt-1', 'tab-1:leaf-1', 'intent-sync')
    const href = sessionOpenHref(target)!
    // First Date.now() (10_000) passes isHostStackRequestExpired(< 10_005); next Date.now() (10_010) inside armHostStackRequestExpiry expires synchronously!
    const controller = navigateToHostStackRoute(
      fakeNav.navigation,
      fakeNav.router,
      'host-sync',
      target,
      true,
      { deadline: 10_005 }
    )
    await expect(controller.outcome).resolves.toBe(false)
    expect(controller.isActive()).toBe(false)
    expect(fakeNav.router.push).not.toHaveBeenCalled()
    expect(fakeNav.listenerCount()).toBe(0)
    expect(isHostStackOpenCancelled('host-sync', href)).toBe(true)

    // Direct openWhenHostStackCommits with an already-expired deadline also settles without throwing ReferenceError.
    const directPush = vi.fn()
    const directController = openWhenHostStackCommits(
      fakeNav.navigation,
      fakeNav.router,
      'host-sync-2',
      directPush,
      { target, openInHostDocument: true, pushedOpenHref: href, options: { deadline: 10_000 } },
      {
        hostIndexRoute: '[hostId]/index',
        opensInHostStack: () => true,
        opensOverHostList: () => true,
        hostStackRouteHref,
        focusedHostRoute: () => null,
        navigateNow: navigateToHostStackRoute
      }
    )
    await expect(directController.outcome).resolves.toBe(false)
    expect(directController.isActive()).toBe(false)
    expect(directPush).not.toHaveBeenCalled()

    // Also test synchronous expiry during retarget (when Date.now ticks past deadline between check and arm).
    vi.restoreAllMocks()
    let retargetNow = 20_000
    vi.spyOn(Date, 'now').mockImplementation(() => retargetNow)
    const retargetNav = makeFakeNavigation({
      key: 'root',
      index: 0,
      routes: [{ key: 'home-1', name: 'index' }]
    })
    const live = coordinateHostStackNavigation(
      null,
      retargetNav.navigation,
      retargetNav.router,
      'host-ret',
      makeSessionTarget('host-ret', 'wt-1', 'tab-1:leaf-1', 'intent-1'),
      true,
      { deadline: 30_000 }
    )
    vi.spyOn(Date, 'now').mockImplementation(() => {
      const val = retargetNow
      retargetNow += 10
      return val
    })
    const retargeted = coordinateHostStackNavigation(
      live,
      retargetNav.navigation,
      retargetNav.router,
      'host-ret',
      makeSessionTarget('host-ret', 'wt-2', 'tab-2:leaf-2', 'intent-2'),
      true,
      { deadline: 20_005 }
    )
    await expect(retargeted.outcome).resolves.toBe(false)
    expect(retargeted.controller.isActive()).toBe(false)
    expect(retargetNav.listenerCount()).toBe(0)
  })

  it('forwards route-param-clear intent and pane-target-applied notify frames through bridge validation', () => {
    const clearParsed = readBridgeClientMessage(
      JSON.stringify(routeParamClearFrame('paneKey', 'tab-1:leaf-1', 'intent-wire'))
    )
    expect(clearParsed.ok).toBe(true)
    const appliedParsed = readBridgeClientMessage(
      JSON.stringify({
        v: BRIDGE_PROTOCOL_VERSION,
        type: 'notify',
        name: BRIDGE_PANE_TARGET_APPLIED_NOTIFY,
        worktreeId: 'wt-1',
        paneKey: 'tab-1:leaf-1',
        paneIntent: 'intent-wire',
        executionHost: 'runtime:env-1'
      })
    )
    expect(appliedParsed.ok).toBe(true)

    const clears: { param: string; value: string; intent?: string }[] = []
    const applied: BridgePaneTargetApplied[] = []
    const forward = createBridgeNotifyForwarder({
      options: {
        client: connectedClient(),
        host: { id: 'host-a', name: 'Host A', endpoint: 'ws://a', lastConnected: 0 },
        post: () => Promise.resolve(),
        buildId: 'b1',
        sessionId: 's1',
        route: { pathname: '/h/host-a' },
        pageRoutes: ['/h/[hostId]'],
        routeGrants: [],
        sessionEstablished: true,
        readClientIdentity: () => null,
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
        onRouteParamClear: (param, value, intent) => clears.push({ param, value, intent }),
        onPaneTargetApplied: (target) => applied.push(target),
        onRouteRefused: () => {}
      },
      granted: BRIDGE_SHELL_GRANTS,
      initSent: () => true,
      route: () => ({ pathname: '/h/host-a' }),
      onBackClaim: () => {},
      onTerminalKeyRailClaim: () => {},
      onConnectorReturnClaim: () => {}
    })
    expect(BRIDGE_SHELL_GRANTS).toContain(BRIDGE_PANE_TARGET_ACK_GRANT)
    if (clearParsed.ok && clearParsed.message.type === 'notify') {
      forward(clearParsed.message)
    }
    if (appliedParsed.ok && appliedParsed.message.type === 'notify') {
      forward(appliedParsed.message)
    }
    expect(clears).toEqual([{ param: 'paneKey', value: 'tab-1:leaf-1', intent: 'intent-wire' }])
    expect(applied).toEqual([
      {
        worktreeId: 'wt-1',
        paneKey: 'tab-1:leaf-1',
        paneIntent: 'intent-wire',
        executionHost: 'runtime:env-1'
      }
    ])
  })

  it('cancels deferred focus on request expiry without cancelling a newer target that retargeted the same controller', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(5_000)

    const fakeNav = makeFakeNavigation({
      key: 'root',
      index: 0,
      routes: [{ key: 'home-1', name: 'index' }]
    })
    let pending: PendingHostStackNavigation | null = null
    const origin = connectedClient()
    const expiredTarget = makeSessionTarget('host-origin', 'wt-1', 'tab-1:leaf-1', 'intent-expired')
    const expiredHref = sessionOpenHref(expiredTarget)!

    const focusPromise = executeMobileClientFocusRequest({
      originHostId: 'host-origin',
      originClient: origin,
      requestTimeoutMs: 200,
      target: { handle: 'term_1', worktreeId: 'wt-1', tabId: 'tab-1', leafId: 'leaf-1' },
      rpcClients: {
        acquire: vi.fn(() => origin),
        release: vi.fn(),
        getAllClients: () => [{ hostId: 'host-origin', client: origin }],
        subscribeAllHosts: () => () => {},
        subscribeHostState: () => () => {}
      },
      collectCandidates: async () => ({
        directHosts: [],
        relayedHosts: [],
        clientsByHostId: new Map()
      }),
      navigateToPlace: (_place, _worktreeId, _paneKey, options?: HostStackNavigationOptions) => {
        pending = coordinateHostStackNavigation(
          pending,
          fakeNav.navigation,
          fakeNav.router,
          'host-origin',
          expiredTarget,
          true,
          options
        )
        return pending.outcome
      }
    })

    await vi.advanceTimersByTimeAsync(200)
    await expect(focusPromise).resolves.toBe(false)
    expect(isHostStackOpenCancelled('host-origin', expiredHref)).toBe(true)
    fakeNav.emitState(mountedHostIndexState('host-origin'))
    expect(fakeNav.dispatch).not.toHaveBeenCalled()

    const retargetNav = makeFakeNavigation({
      key: 'root',
      index: 0,
      routes: [{ key: 'home-1', name: 'index' }]
    })
    const abort1 = new AbortController()
    const targetA = makeSessionTarget('host-c', 'wt-a', 'tab-a:leaf-a', 'intent-ret-a')
    const targetB = makeSessionTarget('host-c', 'wt-b', 'tab-b:leaf-b', 'intent-ret-b')
    const first = coordinateHostStackNavigation(
      null,
      retargetNav.navigation,
      retargetNav.router,
      'host-c',
      targetA,
      false,
      { deadline: Date.now() + 200, signal: abort1.signal }
    )
    const second = coordinateHostStackNavigation(
      first,
      retargetNav.navigation,
      retargetNav.router,
      'host-c',
      targetB,
      true,
      { deadline: Date.now() + 1_000 }
    )
    await expect(first.outcome).resolves.toBe(false)

    abort1.abort()
    await vi.advanceTimersByTimeAsync(250)
    expect(second.controller.isActive()).toBe(true)
    retargetNav.emitState(mountedHostIndexState('host-c'))
    expect(retargetNav.dispatch).toHaveBeenCalledTimes(1)
    acknowledgeHostStackTargetPaneApplied({
      hostId: 'host-c',
      worktreeId: 'wt-b',
      paneKey: 'tab-b:leaf-b',
      paneIntent: 'intent-ret-b'
    })
    await expect(second.outcome).resolves.toBe(true)
  })

  it('negotiates legacy pageVersion=5 route-param-clear acknowledgements while requiring pane-target-applied on pageVersion>=6', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(8_000)

    const hostNav = makeFakeNavigation(mountedHostIndexState('host-legacy'))
    const openTarget = makeSessionTarget(
      'host-legacy',
      'wt-1',
      'tab-1:leaf-1',
      'intent-legacy-open'
    )
    const openHref = sessionOpenHref(openTarget)!
    const openReq = coordinateHostStackNavigation(
      null,
      hostNav.navigation,
      hostNav.router,
      'host-legacy',
      openTarget,
      true,
      { deadline: Date.now() + 1_000 }
    )
    let latestHook!: ReturnType<typeof usePageOpenTarget>
    const clearedParams: { param: string; value: string; intent?: string }[] = []
    function Harness(props: { route: BridgeInitRoute; session: MobileWebShellSessionState }) {
      latestHook = usePageOpenTarget({
        hostId: 'host-legacy',
        route: props.route,
        session: props.session,
        isFocused: () => true,
        openNatively: vi.fn(),
        onRouteParamClear: (param, value, intent) => clearedParams.push({ param, value, intent })
      })
      return null
    }
    let renderer!: ReactTestRenderer
    act(() => {
      renderer = create(
        createElement(Harness, {
          route: { pathname: '/h/host-legacy', params: { [BRIDGE_OPEN_ROUTE_PARAM]: openHref } },
          session: LEGACY_READY_SESSION
        })
      )
    })
    // Older pageVersion=5 bundle clears `open` without emitting `pane-target-applied`: settles true via legacy path.
    act(() => {
      latestHook.onBridgeRouteParamClear(BRIDGE_OPEN_ROUTE_PARAM, openHref)
    })
    await expect(openReq.outcome).resolves.toBe(true)

    // Direct session route on pageVersion=5 clears `paneKey` without an `intent` field: forwards held intent and settles true.
    clearedParams.length = 0
    const sessionNav = makeFakeNavigation(mountedSessionState('host-legacy', 'wt-1'))
    const directReq = coordinateHostStackNavigation(
      null,
      sessionNav.navigation,
      sessionNav.router,
      'host-legacy',
      makeSessionTarget('host-legacy', 'wt-1', 'tab-2:leaf-2', 'intent-legacy-direct'),
      true,
      { deadline: Date.now() + 1_000 }
    )
    act(() => {
      renderer.update(
        createElement(Harness, {
          route: {
            pathname: '/h/host-legacy/session/wt-1',
            params: {
              paneKey: 'tab-2:leaf-2',
              [SESSION_PANE_INTENT_PARAM]: 'intent-legacy-direct'
            }
          },
          session: LEGACY_READY_SESSION
        })
      )
    })
    act(() => {
      latestHook.onBridgeRouteParamClear('paneKey', 'tab-2:leaf-2')
    })
    expect(clearedParams).toEqual([
      { param: 'paneKey', value: 'tab-2:leaf-2', intent: 'intent-legacy-direct' }
    ])
    await expect(directReq.outcome).resolves.toBe(true)
    act(() => {
      renderer.unmount()
    })
  })
})
