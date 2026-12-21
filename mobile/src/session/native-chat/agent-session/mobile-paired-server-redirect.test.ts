import { afterEach, beforeEach, expect, it, vi } from 'vitest'
vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) }
}))
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { SendRequestOptions } from '../../../transport/rpc/unvalidated-rpc-request-port'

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
    sendRequest: async (method, params, options) => ({
      id: method,
      ok: true,
      result: handler(method, params, options)
    })
  } as unknown as RpcClient
}
it.each(['fp-original', 'fp-replacement'])(
  'opens only the recorded peer (%s)',
  async (fingerprint) => {
    let redirectedOpens = 0
    const home = client((method, _params, options) => {
      if (!options?.envelope?.executionHost && method === 'orchestration.partyOpen') {
        return {
          location: null,
          pairedServer: 'server-replaced',
          pairedServerFingerprint: 'fp-original'
        }
      }
      if (method === 'status.get') {
        return { peerFingerprint: fingerprint }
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
    if (fingerprint === 'fp-original') {
      expect(result).toMatchObject({
        worktreeId: 'folder:/seed',
        resolvedHost: { hostId: 'seed-home', executionHost: 'runtime:server-replaced' }
      })
      expect(redirectedOpens).toBe(1)
    } else {
      expect('failure' in result).toBe(true)
      expect(redirectedOpens).toBe(0)
    }
  }
)
