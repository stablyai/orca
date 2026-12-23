import { describe, expect, it, vi } from 'vitest'

vi.mock('../../host-credentials/pairing-keychain', () => ({
  readPairingKeychainItem: async () => null,
  writePairingKeychainItem: async () => {},
  deletePairingKeychainItem: async () => {}
}))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async () => null, setItem: async () => {} }
}))
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))

import { routeSharedAgentCalls } from '../../bots/shared-agents/shared-agent-call-routing'
import { sendHostStatusRead } from '../../query/host-status-query'
import { subscribeSharedClientEvents } from '../../transport/connection/shared-client-events'
import type { HostStatusReply } from '../../transport/hosts/host-status-reply-schema'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { createBridgeHost } from './bridge-host'
import type { BridgeHostDiagnostic } from './bridge-host-contract'
import {
  bridgeId,
  clientFrame,
  createFakeRpcClient,
  flushBridge,
  rpcSuccess
} from '../test-support/bridge-host-test-fakes'

const VALID_STATUS: HostStatusReply = {
  protocolVersion: 1,
  minCompatibleMobileVersion: 1,
  appVersion: '1.2.3',
  capabilities: ['worktree.ps']
}

function makeHost(args: {
  client: RpcClient
  post: (json: string) => Promise<void>
  readHostStatus?: () => HostStatusReply | null
  onDiagnostic?: (diagnostic: BridgeHostDiagnostic) => void
  sessionEstablished?: boolean
}) {
  return createBridgeHost({
    client: args.client,
    post: args.post,
    buildId: 'build-1',
    sessionId: 'session-1',
    route: { pathname: '/h/[hostId]', params: { hostId: 'host-1' } },
    pageRoutes: ['/h/[hostId]'],
    routeGrants: [],
    readHostStatus: args.readHostStatus,
    sessionEstablished: args.sessionEstablished ?? false,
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
    onRouteRefused: () => {},
    onDiagnostic: args.onDiagnostic
  })
}

const idleSharedAgents = {
  ready: () => Promise.resolve(),
  loaded: () => true,
  find: () => undefined,
  call: () => Promise.reject(new Error('unused')),
  subscribe: () => () => {},
  watch: () => () => {}
}

describe('bridge host boot gating and host-open RPC dedupe', () => {
  it('suppresses state and connectionPath posts before ready so post-failed is not latched during boot', async () => {
    let state: 'handshaking' | 'connected' = 'handshaking'
    const pathListeners = new Set<() => void>()
    const client = createFakeRpcClient({
      getState: () => state,
      onConnectionPathChange: (listener) => {
        pathListeners.add(listener)
        return () => pathListeners.delete(listener)
      }
    })
    let allowPost = false
    const posted: unknown[] = []
    const diagnostics: BridgeHostDiagnostic[] = []

    const host = makeHost({
      client,
      post: async (json) => {
        if (!allowPost) {
          throw new Error('null replyProxy')
        }
        posted.push(JSON.parse(json))
      },
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic)
    })

    state = 'connected'
    client.pushState('connected')
    pathListeners.forEach((listener) => listener())
    await flushBridge()

    expect(posted).toEqual([])
    expect(diagnostics).toEqual([])

    allowPost = true
    host.receive(clientFrame({ type: 'ready', connectionPathFrames: true }))
    await flushBridge()

    expect(posted).toHaveLength(1)
    expect(posted[0]).toMatchObject({ type: 'init', connection: { state: 'connected' } })

    allowPost = false
    client.pushState('reconnecting')
    await flushBridge()

    expect(diagnostics.map((d) => d.kind)).toEqual(['post-failed'])
    host.dispose()
  })

  it('fans out runtime.clientEvents.subscribe through the native shared stream and honors holdReplay', async () => {
    let connectedAt = 100
    const nativeClient = createFakeRpcClient({
      getLastConnectedAt: () => connectedAt,
      getGeneration: () => 1
    })
    const routedClient = routeSharedAgentCalls(nativeClient, 'host-1', idleSharedAgents)
    const nativeEvents: unknown[] = []
    const stopNative = subscribeSharedClientEvents(nativeClient, (event) =>
      nativeEvents.push(event)
    )

    expect(nativeClient.streams).toHaveLength(1)
    nativeClient.streams[0]!.emit({ type: 'ready', subscriptionId: 'sub-1' })

    let status: HostStatusReply | null = VALID_STATUS
    const posted: unknown[] = []
    const host = makeHost({
      client: routedClient,
      readHostStatus: () => status,
      post: async (json) => {
        posted.push(JSON.parse(json))
      }
    })
    host.receive(clientFrame({ type: 'ready' }))
    await flushBridge()
    posted.length = 0

    const subId = bridgeId(1)
    host.receive(
      clientFrame({
        type: 'subscribe',
        id: subId,
        method: 'runtime.clientEvents.subscribe',
        params: null
      })
    )
    await flushBridge()

    expect(nativeClient.streams).toHaveLength(1)
    expect(posted).toEqual([
      expect.objectContaining({ type: 'event', id: subId, payload: { type: 'ready' } })
    ])

    nativeClient.streams[0]!.emit({ type: 'worktreeRowsChanged' })
    await flushBridge()
    expect(posted.at(-1)).toMatchObject({
      type: 'event',
      id: subId,
      payload: { type: 'worktreeRowsChanged' }
    })

    const holdAndRelease = async (at: number, emitHeld: () => void) => {
      status = null
      host.publishHostStatus()
      await flushBridge()
      posted.length = 0
      connectedAt = at
      emitHeld()
      await flushBridge()
      expect(posted).toEqual([])
      status = VALID_STATUS
      host.publishHostStatus()
      await flushBridge()
    }

    // Preserve held ready snapshot when no later event invalidates it.
    const snapReady = {
      type: 'ready',
      subscriptionId: 'sub-2',
      snapshot: { nativeChatCiResultLines: true }
    }
    await holdAndRelease(200, () => nativeClient.streams[0]!.emit(snapReady))
    expect(posted).toEqual([
      expect.objectContaining({ type: 'init' }),
      expect.objectContaining({ type: 'event', id: subId, payload: snapReady })
    ])

    // Collapse back to bare ready if a live event arrives after ready while held.
    await holdAndRelease(300, () => {
      nativeClient.streams[0]!.emit({
        type: 'ready',
        subscriptionId: 'sub-3',
        snapshot: { nativeChatCiResultLines: false }
      })
      nativeClient.streams[0]!.emit({ type: 'reposChanged' })
    })
    expect(posted).toEqual([
      expect.objectContaining({ type: 'init' }),
      expect.objectContaining({ type: 'event', id: subId, payload: { type: 'ready' } })
    ])

    // Canceling the page stream keeps the native shared stream open.
    host.receive(clientFrame({ type: 'cancel', id: subId, target: 'subscription' }))
    await flushBridge()
    expect(nativeClient.streams[0]!.unsubscribes).toBe(0)

    stopNative()
    await flushBridge()
    expect(nativeClient.streams[0]!.unsubscribes).toBe(1)
    host.dispose()
  })

  it('coalesces bare status.get across native and page bridge without conflating probe or enveloped requests', async () => {
    const nativeClient = createFakeRpcClient({
      getLastConnectedAt: () => 500,
      getGeneration: () => 1
    })
    const routedClient = routeSharedAgentCalls(nativeClient, 'host-1', idleSharedAgents)
    const posted: unknown[] = []
    const host = makeHost({
      client: routedClient,
      post: async (json) => {
        posted.push(JSON.parse(json))
      }
    })
    host.receive(clientFrame({ type: 'ready' }))
    await flushBridge()
    posted.length = 0

    const nativeRead = sendHostStatusRead(nativeClient)
    const bareId = bridgeId(1)
    const probeId = bridgeId(2)
    const envelopedId = bridgeId(3)
    host.receive(clientFrame({ type: 'request', id: bareId, method: 'status.get' }))
    host.receive(
      clientFrame({
        type: 'request',
        id: probeId,
        method: 'status.get',
        params: { probe: true }
      })
    )
    host.receive(
      clientFrame({
        type: 'request',
        id: envelopedId,
        method: 'status.get',
        envelope: { executionHost: 'runtime:srv-1' }
      })
    )

    expect(nativeClient.requests).toHaveLength(3)
    expect(nativeClient.requests[0]!.args).toEqual(['status.get'])
    expect(nativeClient.requests[1]!.args).toEqual(['status.get', { probe: true }, undefined])
    expect(nativeClient.requests[2]!.args).toEqual([
      'status.get',
      undefined,
      { envelope: { executionHost: 'runtime:srv-1' } }
    ])

    const reply = rpcSuccess('r-1', VALID_STATUS)
    nativeClient.requests[0]!.resolve(reply)
    await expect(nativeRead).resolves.toBe(reply)
    await flushBridge()

    expect(posted).toEqual([expect.objectContaining({ type: 'reply', id: bareId, payload: reply })])
    host.dispose()
  })
})
