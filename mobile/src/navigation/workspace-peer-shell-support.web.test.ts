import { expect, it, vi } from 'vitest'
import { createBridgeRpcClient } from '../mobile-web-shell/bridge/bridge-rpc-client'
import { createBridgeInitFrame } from '../mobile-web-shell/bridge/protocol/bridge-init-frame'
import { handOffRoute } from './route-handoff.web'

vi.mock('expo-router', () => ({}))

it.each([false, true])(
  'a newer page requires a peer-aware shell only for pinned routes, supported=%s',
  (supported) => {
    let receive: (json: string) => void = () => {}
    const client = createBridgeRpcClient({
      send: () => {},
      onMessage: (listener) => {
        receive = listener
        return () => {}
      }
    })
    receive(
      JSON.stringify(
        createBridgeInitFrame({
          sessionId: 'seed-session',
          buildId: 'seed-page',
          connection: {
            state: 'connected',
            reconnectAttempt: 0,
            lastConnectedAt: 1,
            lastInboundAt: 1,
            generation: 1
          },
          route: { pathname: '/h/seed' },
          pageRoutes: ['/h/[hostId]/session/[worktreeId]'],
          granted: ['navigate', 'rpcEnvelope', ...(supported ? ['workspacePeerRoutes'] : [])],
          host: { id: 'seed', name: 'Seed', endpoint: 'ws://seed', lastConnected: 1 },
          storage: {}
        })
      )
    )
    try {
      const href = '/h/seed/session/workspace?executionHost=runtime%3Aseed'
      expect(handOffRoute(client, href, () => {})).toBe('local')
      expect(client.notifyNavigate(href)).toBe(true)
      const ambiguous = `${href}&expectedPeerFingerprint=&expectedPeerFingerprint=other`
      expect(handOffRoute(client, ambiguous, () => {})).toBe('refused')
      expect(client.notifyNavigate(`/h/seed?open=${encodeURIComponent(ambiguous)}`)).toBe(false)
      const pinned = `${href}&expectedPeerFingerprint=original-peer`
      expect(handOffRoute(client, pinned, () => {})).toBe(supported ? 'local' : 'refused')
      expect(client.notifyNavigate(pinned)).toBe(supported)
      expect(client.notifyNavigate(`/h/seed?open=${encodeURIComponent(pinned)}`)).toBe(supported)
      expect(
        client.notifyNavigate(
          `/h/seed?open=/h/seed/session/workspace?note=a?b&expectedPeerFingerprint=original-peer`
        )
      ).toBe(supported)
    } finally {
      client.close()
    }
  }
)
