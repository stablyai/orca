import { pairedPeerFingerprint } from '../../../transport/encryption/paired-peer-fingerprint'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) }
}))
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { SendRequestOptions } from '../../../transport/rpc/unvalidated-rpc-request-port'
import { seedConnectionHostStatus } from '../../../query/host-status-query'

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1000)
})
afterEach(() => vi.useRealTimers())
const source = {
  kind: 'sender' as const,
  party: { address: 'dispatch:ctx_0123456789ab', terminalHandle: null, orcaSessionId: null },
  messageIds: []
}
function client(
  handler: (method: string, params: unknown, options: SendRequestOptions | undefined) => unknown
): RpcClient {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture implements the transport methods used by opening and discovery.
  return {
    getState: () => 'connected',
    getGeneration: () => 1,
    getLastConnectedAt: () => 1000,
    getReconnectAttempt: () => 0,
    onStateChange: () => () => {},
    sendRequest: async (method: string, params?: unknown, options?: SendRequestOptions) => ({
      id: method,
      ok: true,
      result: handler(method, params, options) ?? {
        tabs: [{ type: 'agent-session', id: 'seed-tab', sessionId: 'seed-chat', agent: 'claude' }]
      }
    })
  } as unknown as RpcClient
}
it.each([
  ['fp-original', true, true, true],
  ['fp-original', true, true, false],
  ['fp-replacement', true, true, true],
  ['fp-original', false, true, true],
  ['fp-original', true, false, true]
] as const)(
  'opens only the recorded peer (%s), binding=%s, recorded=%s, shell=%s',
  async (fingerprint, binding, recorded, shell) => {
    let redirectedOpens = 0
    const boundPeers: unknown[] = []
    const home = client((method, _params, options) => {
      if (!options?.envelope?.executionHost && method === 'orchestration.partyOpen') {
        return {
          location: null,
          pairedServer: 'server-replaced',
          pairedServerFingerprint: recorded ? 'fp-original' : undefined
        }
      }
      if (options?.envelope?.executionHost && method !== 'status.get') {
        boundPeers.push(options.envelope.expectedPeerFingerprint)
      }
      if (method === 'status.get') {
        expect(options?.envelope?.idlePassive).toBe(true)
        return {
          peerFingerprint: fingerprint,
          capabilities: binding ? ['mobile.relay-peer-binding.v1'] : []
        }
      }
      if (method === 'mobileRelay.hosts.list') {
        return {
          hosts: [
            {
              hostId: 'runtime:server-replaced',
              label: 'Seed server',
              relay: 'ready',
              health: 'available'
            }
          ]
        }
      }
      if (method === 'orchestration.partyOpen') {
        redirectedOpens++
        return { location: { kind: 'chat', sessionId: 'seed-chat', worktreeId: 'folder:/seed' } }
      }
    })
    home.supportsWorkspacePeerRoutes = () => shell
    const { openMobileStructuredSessionWithRedirect } =
      await import('./mobile-paired-server-redirect')
    const result = await openMobileStructuredSessionWithRedirect({
      client: home,
      current: () => true,
      source,
      deadline: 11000,
      hostContext: {
        hostId: 'seed-home',
        getAllClients: () => [{ hostId: 'seed-home', client: home }]
      }
    })
    if (fingerprint === 'fp-original' && binding && recorded && shell) {
      expect(result).toMatchObject({
        worktreeId: 'folder:/seed',
        resolvedHost: {
          hostId: 'seed-home',
          executionHost: 'runtime:server-replaced',
          expectedPeerFingerprint: 'fp-original'
        }
      })
      expect(redirectedOpens).toBe(1)
      expect([...new Set(boundPeers)]).toEqual(['fp-original'])
    } else {
      expect('failure' in result).toBe(true)
      expect(redirectedOpens).toBe(0)
    }
  }
)

it.each([false, true])(
  'binds direct redirects to the selected client (replaced=%s)',
  async (replace) => {
    const key = 'mt1RN5NZVzOzfULPE4FZDgLGFf54JQ0xpH5Rph3vqW8='
    const peer = 'BXEzAxQuGWSoZbxzTil8XiHn8N5i34kEujby8z2gWA4'
    const home = client(() => ({
      location: null,
      pairedServer: 'seed-server',
      pairedServerFingerprint: peer
    }))
    const clone = client(() => undefined)
    let replaced = false
    const target = client((method) => {
      if (method === 'orchestration.partyOpen') {
        replaced = replace
        return { location: { kind: 'chat', sessionId: 'seed-chat', worktreeId: 'folder:/seed' } }
      }
    })
    const forged = client(() => ({ peerFingerprint: peer }))
    seedConnectionHostStatus(forged, { peerFingerprint: peer })
    const { openMobileStructuredSessionWithRedirect } =
      await import('./mobile-paired-server-redirect')
    const result = await openMobileStructuredSessionWithRedirect({
      client: home,
      current: () => true,
      source,
      deadline: 11000,
      hostContext: {
        hostId: 'seed-home',
        getAllClients: () => [
          {
            hostId: 'forged',
            client: forged,
            pairedPeerFingerprint: 'JVCN9Sl1zxZpqyqL8JRFkZpstzhhN5aolaztybkVELE'
          },
          {
            hostId: 'seed-target',
            client: replaced ? clone : target,
            pairedPeerFingerprint: pairedPeerFingerprint(key)
          }
        ]
      }
    })
    if (replace) {
      expect(result).toMatchObject({ failure: { reason: 'unreachable' } })
    } else {
      expect(result).toMatchObject({
        worktreeId: 'folder:/seed',
        resolvedHost: { hostId: 'seed-target' }
      })
    }
  }
)
