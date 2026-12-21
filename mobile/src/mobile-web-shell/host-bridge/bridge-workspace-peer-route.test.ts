import { expect, it, vi } from 'vitest'

vi.mock('../../host-credentials/pairing-keychain', () => ({
  readPairingKeychainItem: async () => null,
  writePairingKeychainItem: async () => {},
  deletePairingKeychainItem: async () => {}
}))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async () => null, setItem: async () => {} }
}))
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))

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
  onRouteRefused?: (issue: string) => void
  sessionEstablished?: boolean
  route?: import('../bridge/protocol/bridge-init-route').BridgeInitRoute
  sessionBack?: import('./bridge-host-back').BridgeSessionBack
}) {
  return createBridgeHost({
    client: args.client,
    post: args.post,
    buildId: 'build-1',
    sessionId: 'session-1',
    route: args.route ?? { pathname: '/h/host-1' },
    sessionBack: args.sessionBack,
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
    onRouteRefused: args.onRouteRefused ?? (() => {}),
    onDiagnostic: args.onDiagnostic
  })
}

it.each([false, true])(
  'never forwards a pinned selector to a page without peer support, established=%s',
  async (established) => {
    const client = createFakeRpcClient()
    const pinned = {
      pathname: '/h/host-1/session/seed',
      params: { executionHost: 'runtime:seed', expectedPeerFingerprint: 'original-peer' }
    }
    const host = makeHost({
      client,
      route: pinned,
      sessionEstablished: established,
      post: async () => {},
      readHostStatus: () => VALID_STATUS
    })
    try {
      host.receive(clientFrame({ type: 'ready' }))
      host.receive(
        clientFrame({
          type: 'request',
          id: bridgeId(1),
          method: 'session.tabs.list',
          params: { worktreeId: 'seed' },
          envelope: { executionHost: 'runtime:seed' }
        })
      )
      host.receive(
        clientFrame({
          type: 'subscribe',
          id: bridgeId(2),
          method: 'events',
          params: { worktreeId: 'seed' },
          envelope: { executionHost: 'runtime:seed' }
        })
      )
      await flushBridge()
      expect(client.requests).toHaveLength(0)
      expect(client.streams).toHaveLength(0)
      host.receive(clientFrame({ type: 'ready', workspacePeerRoutes: true }))
      host.receive(
        clientFrame({
          type: 'request',
          id: bridgeId(3),
          method: 'session.tabs.list',
          params: { worktreeId: 'seed' },
          envelope: { executionHost: 'runtime:seed', expectedPeerFingerprint: 'original-peer' }
        })
      )
      expect(client.requests).toHaveLength(1)
      expect(host.readSessionBack().workspacePeerRoutes).toBe(true)
      const rebuilt = makeHost({
        client,
        route: pinned,
        sessionEstablished: true,
        sessionBack: host.readSessionBack(),
        post: async () => {},
        readHostStatus: () => VALID_STATUS
      })
      rebuilt.receive(
        clientFrame({
          type: 'request',
          id: bridgeId(4),
          method: 'session.tabs.list',
          params: { worktreeId: 'seed' },
          envelope: { executionHost: 'runtime:seed', expectedPeerFingerprint: 'original-peer' }
        })
      )
      expect(client.requests).toHaveLength(2)
      rebuilt.dispose()
      client.requests[0].resolve(rpcSuccess('seed', {}))
      await flushBridge()
    } finally {
      host.dispose()
    }
  }
)

it('keeps a legacy signed-in document eligible for unpinned routes and refuses a pinned open target', () => {
  const client = createFakeRpcClient()
  const refusals: string[] = []
  const host = makeHost({
    client,
    onRouteRefused: (issue) => refusals.push(issue),
    sessionEstablished: true,
    post: async () => {},
    readHostStatus: () => VALID_STATUS
  })
  try {
    host.receive(clientFrame({ type: 'ready' }))
    host.receive(
      clientFrame({
        type: 'request',
        id: bridgeId(1),
        method: 'session.tabs.list',
        params: { worktreeId: 'seed' }
      })
    )
    expect(client.requests).toHaveLength(1)
    host.publishRoute({
      pathname: '/h/host-1',
      params: {
        open: '/h/host-1/session/seed?executionHost=runtime%3Aseed&expectedPeerFingerprint=original-peer'
      }
    })
    expect(host.readSessionBack().workspacePeerRoutes).toBeUndefined()
    expect(refusals).toEqual(['workspace-peer-routes-unsupported'])
  } finally {
    host.dispose()
  }
})
