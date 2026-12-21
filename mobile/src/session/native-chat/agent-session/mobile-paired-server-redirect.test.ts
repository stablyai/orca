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
      result: handler(method, params, options)
    })
  } as unknown as RpcClient
}
it.each([
  ['fp-original', true, true],
  ['fp-replacement', true, true],
  ['fp-original', false, true],
  ['fp-original', true, false]
] as const)(
  'opens only the recorded peer (%s), binding=%s, recorded=%s',
  async (fingerprint, binding, recorded) => {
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
      if (method === 'session.tabs.list') {
        return {
          tabs: [{ type: 'agent-session', id: 'seed-tab', sessionId: 'seed-chat', agent: 'claude' }]
        }
      }
      if (method === 'session.tabs.activate') {
        return { tabs: [] }
      }
      return { installations: [] }
    })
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
    if (fingerprint === 'fp-original' && binding && recorded) {
      expect(result).toMatchObject({
        worktreeId: 'folder:/seed',
        resolvedHost: {
          hostId: 'seed-home',
          executionHost: 'runtime:server-replaced',
          expectedPeerFingerprint: 'fp-original'
        }
      })
      expect(redirectedOpens).toBe(1)
      expect(boundPeers.length).toBeGreaterThan(0)
      expect(boundPeers.every((peer) => peer === 'fp-original')).toBe(true)
    } else {
      expect('failure' in result).toBe(true)
      expect(redirectedOpens).toBe(0)
    }
  }
)

it('refreshes an incomplete cached identity before opening a directly paired peer', async () => {
  const home = client(() => ({
    location: null,
    pairedServer: 'seed-server',
    pairedServerFingerprint: 'fp-original'
  }))
  const target = client((method) => {
    if (method === 'status.get') {
      return { peerFingerprint: 'fp-original' }
    }
    if (method === 'orchestration.partyOpen') {
      return { location: { kind: 'chat', sessionId: 'seed-chat', worktreeId: 'folder:/seed' } }
    }
    return {
      tabs: [{ type: 'agent-session', id: 'seed-tab', sessionId: 'seed-chat', agent: 'claude' }]
    }
  })
  seedConnectionHostStatus(target, { runtimeId: 'seed-runtime' })
  const { openMobileStructuredSessionWithRedirect } =
    await import('./mobile-paired-server-redirect')
  expect(
    await openMobileStructuredSessionWithRedirect({
      client: home,
      current: () => true,
      source,
      deadline: 11000,
      hostContext: {
        hostId: 'seed-home',
        getAllClients: () => [{ hostId: 'seed-target', client: target }]
      }
    })
  ).toMatchObject({ worktreeId: 'folder:/seed', resolvedHost: { hostId: 'seed-target' } })
})
