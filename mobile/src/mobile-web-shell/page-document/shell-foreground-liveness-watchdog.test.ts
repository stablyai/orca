import { describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) },
  Platform: { OS: 'ios', select: (options: Record<string, unknown>) => options.ios }
}))
vi.mock('expo-file-system', () => ({ Directory: class {}, File: class {}, Paths: {} }))

import { MOBILE_WEB_BUNDLE_CAPABILITY } from '../../../../src/shared/mobile-web-bundle/mobile-web-bundle-capability'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { createBridgeRpcClient } from '../bridge/bridge-rpc-client'
import { BRIDGE_APP_RESUMED_FRAME } from '../bridge/page-lifecycle/bridge-app-resumed'
import { BRIDGE_LIVENESS_PROBE_FRAME } from '../bridge/page-lifecycle/bridge-page-liveness'
import type { ShellLifecycleLine } from '../diagnostics/shell-lifecycle-line-recorder'
import { EMPTY_SHELL_LOG_TRACE, shellSessionStepLines } from '../diagnostics/shell-lifecycle-log'
import { createBridgeHost } from '../host-bridge/bridge-host'
import type { MobileWebPageRoute } from '../routing/page-route-policy'
import {
  createMobileWebShellSession,
  reduceMobileWebShellSession
} from '../session/mobile-web-shell-session'
import type {
  CachedGeneration,
  MobileWebShellGates,
  MobileWebShellSession
} from '../session/mobile-web-shell-session-contract'
import {
  createShellForegroundLivenessWatchdog,
  type ShellForegroundLivenessSnapshot
} from './shell-foreground-liveness-watchdog'

const ROUTES: MobileWebPageRoute[] = [
  { pathname: '/h/[hostId]/session/[worktreeId]', grants: [] },
  { pathname: '/h/[hostId]', grants: [] }
]

const COMPAT = {
  schemaVersion: 1,
  runtimeProtocolVersion: 1,
  minCompatibleRuntimeProtocolVersion: 1,
  pageVersion: 4
}

function stubRpcClient(getState: () => ConnectionState = () => 'connected'): RpcClient {
  return {
    sendRequest: () => Promise.reject(new Error('offline')),
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: () => {},
    getState,
    getReconnectAttempt: () => (getState() === 'connected' ? 0 : 2),
    getLastConnectedAt: () => null,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
}

function createReadySession(
  routePathname = '/h/secret-host-token-99/session/Users-alice-private-repo?token=secret-jwt-123',
  buildId = 'build-1234567890abcdef',
  sessionId = 'session-abcdef1234567890'
): MobileWebShellSession {
  const gates: MobileWebShellGates = {
    statusPending: false,
    statusReadable: true,
    reachability: 'connected',
    hostCapabilities: [MOBILE_WEB_BUNDLE_CAPABILITY],
    hostStatus: { protocolVersion: 1, minCompatibleMobileVersion: 1 }
  }
  const cached: CachedGeneration = {
    buildId,
    directory: `/cache/host-1/generations/${buildId}`,
    totalBytes: 1024,
    routes: ROUTES,
    compat: COMPAT
  }
  let session = createMobileWebShellSession(routePathname)
  session = reduceMobileWebShellSession(session, { type: 'gates-changed', gates }).session
  session = reduceMobileWebShellSession(session, {
    type: 'cache-read',
    flow: session.flow,
    generation: cached
  }).session
  session = reduceMobileWebShellSession(session, {
    type: 'activated',
    flow: session.flow,
    generationDirectory: cached.directory,
    sessionId,
    buildId,
    totalBytes: 1024,
    elapsedMs: 25
  }).session
  return session
}

function snapshotOf(
  session: MobileWebShellSession,
  connState: ConnectionState = 'connected'
): ShellForegroundLivenessSnapshot {
  return {
    state: session.state,
    pageReady: session.pageReady,
    pagePainted: session.pagePainted,
    flow: session.flow,
    routePathname: session.routePathname,
    connState,
    autoRemountedOnce: session.autoRemountedOnce
  }
}

describe('shell foreground liveness watchdog & bridge livenessAck contract', () => {
  it('never arms the foreground watchdog timer for legacy cached bundles lacking livenessAckFrames, when pageReady is false, or when postJson returns false', async () => {
    let session = createReadySession()
    const armedTimers: (() => void)[] = []
    let timeouts = 0
    const postedToLegacy: unknown[] = []
    let allowPost = true

    const legacyHost = createBridgeHost({
      client: stubRpcClient(),
      post: async (json) => {
        if (!allowPost) {
          throw new Error('BridgeViewGoneError')
        }
        postedToLegacy.push(JSON.parse(json))
      },
      buildId: 'build-1234567890abcdef',
      sessionId: 'session-abcdef1234567890',
      route: { pathname: '/h/[hostId]', params: { hostId: 'host-1' } },
      pageRoutes: ['/h/[hostId]'],
      routeGrants: [],
      sessionEstablished: false,
      host: { id: 'host-1', name: 'Host 1', endpoint: 'ws://127.0.0.1:4100', lastConnected: 0 },
      readClientIdentity: () => null,
      readStorage: () => ({ storage: {}, storageOversize: [] }),
      onStorageWrite: () => {},
      onNavigate: () => {},
      serveNativeVerb: () => Promise.reject(new Error('unused')),
      onExternalLink: () => {},
      onHaptic: () => {},
      onNavigateBack: () => 'popped',
      onPageFault: () => {},
      onPageReady: () => {
        session = reduceMobileWebShellSession(session, { type: 'page-ready' }).session
      },
      onPagePainted: () => {},
      onPageBackClaim: () => {},
      onPageLocation: () => {},
      onRouteParamClear: () => {},
      onRouteRefused: () => {}
    })

    const watchdog = createShellForegroundLivenessWatchdog({
      readSnapshot: () => snapshotOf(session),
      sendProbe: (expectedSessionId, probeId) =>
        legacyHost.sendLivenessProbe(expectedSessionId, probeId),
      setForegroundTimer: (callback) => {
        armedTimers.push(callback)
        return () => {}
      },
      onTimeout: () => {
        timeouts += 1
      }
    })

    // Gate (a): before pageReady, probe skips immediately without arming timer.
    expect(await watchdog.probe()).toBe('skipped-not-ready')
    expect(armedTimers).toHaveLength(0)

    // Gate (b): legacy cached page sends ready WITHOUT livenessAckFrames -> never receives livenessProbe and never arms timer.
    legacyHost.receive(JSON.stringify({ v: 1, type: 'ready', appResumedFrames: true }))
    expect(session.pageReady).toBe(true)
    postedToLegacy.length = 0

    expect(await watchdog.probe()).toBe('skipped-not-delivered')
    expect(postedToLegacy).toEqual([])
    expect(armedTimers).toHaveLength(0)
    expect(timeouts).toBe(0)
    legacyHost.dispose()

    // Gate (c): modern page advertises livenessAckFrames: true, but native post rejects -> postJson resolves false -> timer NEVER armed.
    const modernHost = createBridgeHost({
      client: stubRpcClient(),
      post: async () => {
        if (!allowPost) {
          throw new Error('BridgeViewGoneError')
        }
      },
      buildId: 'build-1234567890abcdef',
      sessionId: 'session-abcdef1234567890',
      route: { pathname: '/h/[hostId]', params: { hostId: 'host-1' } },
      pageRoutes: ['/h/[hostId]'],
      routeGrants: [],
      sessionEstablished: false,
      host: { id: 'host-1', name: 'Host 1', endpoint: 'ws://127.0.0.1:4100', lastConnected: 0 },
      readClientIdentity: () => null,
      readStorage: () => ({ storage: {}, storageOversize: [] }),
      onStorageWrite: () => {},
      onNavigate: () => {},
      serveNativeVerb: () => Promise.reject(new Error('unused')),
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
    modernHost.receive(JSON.stringify({ v: 1, type: 'ready', livenessAckFrames: true }))
    allowPost = false

    const failingPostWatchdog = createShellForegroundLivenessWatchdog({
      readSnapshot: () => snapshotOf(session),
      sendProbe: (expectedSessionId, probeId) =>
        modernHost.sendLivenessProbe(expectedSessionId, probeId),
      setForegroundTimer: (callback) => {
        armedTimers.push(callback)
        return () => {}
      },
      onTimeout: () => {
        timeouts += 1
      }
    })
    expect(await failingPostWatchdog.probe()).toBe('skipped-not-delivered')
    expect(armedTimers).toHaveLength(0)
    expect(timeouts).toBe(0)
    modernHost.dispose()
  })

  it('answers foreground livenessProbe over the local bridge even while RPC network is offline without ever remounting a healthy page', async () => {
    let connState: ConnectionState = 'reconnecting'
    let session = createReadySession()
    const diagnostics: ShellLifecycleLine[] = []
    let timeouts = 0
    const pageInbox: { listener: ((json: string) => void) | null } = { listener: null }
    const pendingToPage: string[] = []

    const host = createBridgeHost({
      client: stubRpcClient(() => connState),
      post: async (json) => {
        pendingToPage.push(json)
      },
      buildId: 'build-1234567890abcdef',
      sessionId: 'session-abcdef1234567890',
      route: { pathname: '/h/[hostId]', params: { hostId: 'host-1' } },
      pageRoutes: ['/h/[hostId]'],
      routeGrants: [],
      sessionEstablished: false,
      host: { id: 'host-1', name: 'Host 1', endpoint: 'ws://127.0.0.1:4100', lastConnected: 0 },
      readClientIdentity: () => null,
      readStorage: () => ({ storage: {}, storageOversize: [] }),
      onStorageWrite: () => {},
      onNavigate: () => {},
      serveNativeVerb: () => Promise.reject(new Error('unused')),
      onExternalLink: () => {},
      onHaptic: () => {},
      onNavigateBack: () => 'popped',
      onPageFault: () => {},
      onPageReady: () => {
        session = reduceMobileWebShellSession(session, { type: 'page-ready' }).session
      },
      onPagePainted: () => {
        session = reduceMobileWebShellSession(session, { type: 'page-painted' }).session
      },
      onPageBackClaim: () => {},
      onPageLocation: () => {},
      onPageLivenessAck: (ackSessionId, probeId) => {
        watchdog.ack(ackSessionId, probeId)
      },
      onRouteParamClear: () => {},
      onRouteRefused: () => {}
    })

    const armedTimers: { callback: () => void; cancelled: boolean }[] = []
    const watchdog = createShellForegroundLivenessWatchdog({
      readSnapshot: () => snapshotOf(session, connState),
      sendProbe: (expectedSessionId, probeId) => host.sendLivenessProbe(expectedSessionId, probeId),
      setForegroundTimer: (callback) => {
        const entry = { callback, cancelled: false }
        armedTimers.push(entry)
        return () => {
          entry.cancelled = true
        }
      },
      onTimeout: () => {
        timeouts += 1
      },
      onDiagnosticLine: (line) => diagnostics.push(line)
    })

    const pageClient = createBridgeRpcClient({
      send: (json) => host.receive(json),
      onMessage: (listener) => {
        pageInbox.listener = listener
        return () => {
          pageInbox.listener = null
        }
      }
    })

    // Deliver init to page and let page report painted while RPC link is offline/reconnecting.
    while (pendingToPage.length > 0) {
      const frame = pendingToPage.shift()
      if (frame) {
        pageInbox.listener?.(frame)
      }
    }
    pageClient.notifyPagePainted()
    expect(session.pageReady).toBe(true)
    expect(session.pagePainted).toBe(true)

    // Probe while RPC is offline: timer arms once postJson resolves, then local bridge livenessAck cancels timer.
    const outcome = await watchdog.probe()
    expect(outcome).toBe('armed')
    expect(armedTimers).toHaveLength(1)
    expect(watchdog.hasArmedTimer()).toBe(true)

    while (pendingToPage.length > 0) {
      const frame = pendingToPage.shift()
      if (frame) {
        pageInbox.listener?.(frame)
      }
    }

    expect(armedTimers[0]?.cancelled).toBe(true)
    expect(watchdog.hasArmedTimer()).toBe(false)
    // Firing the cancelled timer callback does nothing.
    armedTimers[0]?.callback()
    expect(timeouts).toBe(0)

    // Verify privacy-safe diagnostics: redacted 8-char IDs, masked route kind, connState, zero raw tokens/paths.
    const serializedLogs = JSON.stringify(diagnostics)
    expect(serializedLogs).toContain('session=34567890')
    expect(serializedLogs).toContain('build=build-12')
    expect(serializedLogs).toContain('route=session')
    expect(serializedLogs).toContain('conn=reconnecting')
    expect(serializedLogs).not.toContain('secret-host-token-99')
    expect(serializedLogs).not.toContain('Users-alice-private-repo')
    expect(serializedLogs).not.toContain('secret-jwt-123')

    pageClient.close()
    host.dispose()
  })

  it('fences stale acks by {sessionId, flow, probeId}, treats swapSafe as distinct from livenessAck, and transitions silent page -> 1 auto-remount -> non-ready gen 2 -> Retry preserving cache', async () => {
    let session = createReadySession()
    const diagnostics: ShellLifecycleLine[] = []
    const postedFrames: Record<string, unknown>[] = []
    let swapSafeAnswers = 0

    const host = createBridgeHost({
      client: stubRpcClient(),
      post: async (json) => {
        postedFrames.push(JSON.parse(json))
      },
      buildId: 'build-1234567890abcdef',
      sessionId: 'session-abcdef1234567890',
      route: { pathname: '/h/[hostId]', params: { hostId: 'host-1' } },
      pageRoutes: ['/h/[hostId]'],
      routeGrants: [],
      sessionEstablished: false,
      host: { id: 'host-1', name: 'Host 1', endpoint: 'ws://127.0.0.1:4100', lastConnected: 0 },
      readClientIdentity: () => null,
      readStorage: () => ({ storage: {}, storageOversize: [] }),
      onStorageWrite: () => {},
      onNavigate: () => {},
      serveNativeVerb: () => Promise.reject(new Error('unused')),
      onExternalLink: () => {},
      onHaptic: () => {},
      onNavigateBack: () => 'popped',
      onPageFault: () => {},
      onPageReady: () => {
        session = reduceMobileWebShellSession(session, { type: 'page-ready' }).session
      },
      onPagePainted: () => {
        session = reduceMobileWebShellSession(session, { type: 'page-painted' }).session
      },
      onPageBackClaim: () => {},
      onPageLocation: () => {},
      onPageSwapSafe: () => {
        swapSafeAnswers += 1
      },
      onPageLivenessAck: (ackSessionId, probeId) => {
        watchdog.ack(ackSessionId, probeId)
      },
      onRouteParamClear: () => {},
      onRouteRefused: () => {}
    })

    // Modern page completes ready + painted, then wedges before foreground probe.
    host.receive(
      JSON.stringify({
        v: 1,
        type: 'ready',
        appResumedFrames: true,
        livenessAckFrames: true
      })
    )
    host.receive(JSON.stringify({ v: 1, type: 'notify', name: 'pagePainted' }))
    postedFrames.length = 0

    const timerSlot: { callback: (() => void) | null } = { callback: null }
    const watchdog = createShellForegroundLivenessWatchdog({
      readSnapshot: () => snapshotOf(session),
      sendProbe: (expectedSessionId, probeId) => host.sendLivenessProbe(expectedSessionId, probeId),
      setForegroundTimer: (callback) => {
        timerSlot.callback = callback
        return () => {
          timerSlot.callback = null
        }
      },
      onTimeout: ({ sessionId: timedOutSessionId, flow }) => {
        const before = session
        const stepped = reduceMobileWebShellSession(session, {
          type: 'page-liveness-timeout',
          sessionId: timedOutSessionId,
          flow
        })
        diagnostics.push(
          ...shellSessionStepLines(
            before,
            {
              type: 'page-liveness-timeout',
              sessionId: timedOutSessionId,
              flow
            },
            stepped.session,
            EMPTY_SHELL_LOG_TRACE
          )
        )
        session = stepped.session
      },
      onDiagnosticLine: (line) => diagnostics.push(line)
    })

    expect(await watchdog.probe()).toBe('armed')
    const probeFrame = postedFrames.find((frame) => frame.type === BRIDGE_LIVENESS_PROBE_FRAME)
    expect(probeFrame).toBeDefined()
    const firstProbeId = String(probeFrame?.probeId ?? '')

    // swapSafe does NOT acknowledge livenessProbe and wrong probeId/sessionId acks are rejected!
    host.sendAppFrame({ type: BRIDGE_APP_RESUMED_FRAME, round: 1 })
    host.receive(JSON.stringify({ v: 1, type: 'notify', name: 'swapSafe', safe: true, round: 1 }))
    expect(swapSafeAnswers).toBe(1)
    expect(watchdog.ack('wrong-session', firstProbeId)).toBe(false)
    expect(watchdog.ack('session-abcdef1234567890', 'lp_00000000000000wrong')).toBe(false)
    expect(watchdog.hasArmedTimer()).toBe(true)

    // Foreground grace expires -> triggers exactly 1 auto-remount.
    timerSlot.callback?.()
    expect(session.autoRemountedOnce).toBe(true)

    // Late stale ack from generation 1 after remount onto generation 2 is ignored.
    const remounted = reduceMobileWebShellSession(session, {
      type: 'remounted',
      flow: session.flow,
      sessionId: 'session-gen2-98765432'
    })
    session = remounted.session
    watchdog.syncSession('session-gen2-98765432', session.flow)
    expect(watchdog.ack('session-abcdef1234567890', firstProbeId)).toBe(false)

    // Generation 2 loads document but never sends ready -> transitions to Retry (failed) preserving verified cache.
    session = reduceMobileWebShellSession(session, { type: 'document-loaded' }).session
    const finalStep = reduceMobileWebShellSession(session, {
      type: 'page-ready-deadline',
      flow: session.flow
    })
    expect(finalStep.effects).toEqual([])
    expect(finalStep.session.state).toEqual({
      kind: 'failed',
      reason: 'document-load-failed',
      retriedOnce: false,
      buildId: 'build-1234567890abcdef',
      detailKind: 'page-ready-deadline',
      preserveCacheOnRetry: true
    })

    const logDump = JSON.stringify(diagnostics)
    expect(logDump).toContain('outcome=ready->auto-remount')
    expect(logDump).not.toContain('secret-host-token-99')
    expect(logDump).not.toContain('Users-alice-private-repo')
    expect(logDump).not.toContain('secret-jwt-123')

    host.dispose()
  })
})
