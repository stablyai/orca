import { afterEach, describe, expect, it, vi } from 'vitest'
import { BRIDGE_OPEN_ROUTE_PARAM } from '../mobile-web-shell/bridge/page-lifecycle/bridge-route-update'
import { SESSION_PANE_INTENT_PARAM } from '../session/session-pane-intent'
import { executeMobileClientFocusRequest } from '../terminal/links/mobile-terminal-focus-execution'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import {
  coordinateHostStackNavigation,
  HOST_SESSION_ROUTE,
  type HostStackNavigationOptions,
  type HostStackNavigationState,
  type HostStackRootNavigation,
  type HostStackRouter,
  type HostStackRouteTarget,
  type PendingHostStackNavigation
} from './host-stack-navigation'
import {
  acknowledgeHostStackTargetFromRouteParamClear,
  failHostStackTargetForRoute,
  isHostStackOpenCancelled,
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

describe('host-stack target acknowledgement and request expiry', () => {
  afterEach(() => {
    vi.useRealTimers()
    resetHostStackTargetAcknowledgementsForTest()
  })

  it('waits for target-specific page acknowledgement on cold and already-mounted host paths and fails on bundle error, timeout, or supersession', async () => {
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

    const otherHref = sessionOpenHref(
      makeSessionTarget('host-b', 'wt-1', 'tab-1:leaf-1', 'intent-other')
    )!
    acknowledgeHostStackTargetFromRouteParamClear({
      hostId: 'host-b',
      route: { pathname: '/h/host-b', params: { [BRIDGE_OPEN_ROUTE_PARAM]: otherHref } },
      param: BRIDGE_OPEN_ROUTE_PARAM,
      value: otherHref
    })
    await Promise.resolve()
    expect(coldResolved).toBeNull()

    acknowledgeHostStackTargetFromRouteParamClear({
      hostId: 'host-b',
      route: { pathname: '/h/host-b', params: { [BRIDGE_OPEN_ROUTE_PARAM]: openHref1 } },
      param: BRIDGE_OPEN_ROUTE_PARAM,
      value: openHref1
    })
    await expect(cold.outcome).resolves.toBe(true)

    const failedTarget = makeSessionTarget('host-b', 'wt-fail', 'tab-1:leaf-1', 'intent-fail')
    const failedHref = sessionOpenHref(failedTarget)!
    const mountedNav = makeFakeNavigation(mountedHostIndexState('host-b'))
    const mounted = coordinateHostStackNavigation(
      null,
      mountedNav.navigation,
      mountedNav.router,
      'host-b',
      failedTarget,
      true
    )
    let mountedResolved: boolean | null = null
    void mounted.outcome.then((value) => {
      mountedResolved = value
    })
    await Promise.resolve()
    expect(mountedResolved).toBeNull()
    failHostStackTargetForRoute({
      hostId: 'host-b',
      route: { pathname: '/h/host-b', params: { [BRIDGE_OPEN_ROUTE_PARAM]: failedHref } }
    })
    await expect(mounted.outcome).resolves.toBe(false)

    const sessionNav = makeFakeNavigation({
      key: 'root',
      index: 1,
      routes: [
        { key: 'home-1', name: 'index' },
        {
          key: 'h-1',
          name: 'h',
          state: {
            key: 'host-stack-b',
            index: 1,
            routes: [
              { key: 'host-index-b', name: '[hostId]/index', params: { hostId: 'host-b' } },
              {
                key: 'session-1',
                name: HOST_SESSION_ROUTE,
                params: { hostId: 'host-b', worktreeId: 'wt-1' }
              }
            ]
          }
        }
      ]
    })
    const firstPane = coordinateHostStackNavigation(
      null,
      sessionNav.navigation,
      sessionNav.router,
      'host-b',
      makeSessionTarget('host-b', 'wt-1', 'tab-1:leaf-1', 'intent-a'),
      true
    )
    const secondPane = coordinateHostStackNavigation(
      firstPane,
      sessionNav.navigation,
      sessionNav.router,
      'host-b',
      makeSessionTarget('host-b', 'wt-1', 'tab-1:leaf-2', 'intent-b'),
      true
    )
    await expect(firstPane.outcome).resolves.toBe(false)
    acknowledgeHostStackTargetFromRouteParamClear({
      hostId: 'host-b',
      route: {
        pathname: '/h/host-b/session/wt-1',
        params: { paneKey: 'tab-1:leaf-2', [SESSION_PANE_INTENT_PARAM]: 'intent-b' }
      },
      param: 'paneKey',
      value: 'tab-1:leaf-2'
    })
    await expect(secondPane.outcome).resolves.toBe(true)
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
    const hrefB = sessionOpenHref(targetB)!
    acknowledgeHostStackTargetFromRouteParamClear({
      hostId: 'host-c',
      route: { pathname: '/h/host-c', params: { [BRIDGE_OPEN_ROUTE_PARAM]: hrefB } },
      param: BRIDGE_OPEN_ROUTE_PARAM,
      value: hrefB
    })
    await expect(second.outcome).resolves.toBe(true)
  })
})
