import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) }
}))

import type { BotChatTreeWorker } from '../../../../../src/shared/bots/bot-chat-tree'
import { chatPaneKey } from '../../../../../src/shared/agent-session/view/structured-agent-session-projection'
import { openBotItemWorker } from '../../../bots/items/bot-item-worker-open'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { SendRequestOptions } from '../../../transport/rpc/unvalidated-rpc-request-port'
import { relayHostsFeed } from '../../../worktree/execution-hosts/relay-hosts-feed'
import { serverRouteRpcClient } from '../../../worktree/execution-hosts/server-route-rpc-client'
import {
  openMobileStructuredSessionWithRedirect,
  resolveMobilePairedRedirectTarget,
  type MobileResolvedSessionHost
} from './mobile-paired-server-redirect'

const TEST_NOW = 1_700_000_000_000
const REDIRECT_DEADLINE = TEST_NOW + 10_000

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(TEST_NOW)
})

afterEach(() => {
  vi.useRealTimers()
})

type MockHandler = (
  method: string,
  params?: unknown,
  options?: SendRequestOptions
) => Promise<
  { ok: true; result: unknown } | { ok: false; error: { code: string; message: string } }
>

function createMockClient(handler: MockHandler, state: 'connected' | 'disconnected' = 'connected') {
  const sendRequest = vi.fn((method: string, params?: unknown, options?: SendRequestOptions) =>
    handler(method, params, options)
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: redirect tests only exercise getState, getGeneration, getLastConnectedAt, getReconnectAttempt, sendRequest, and onStateChange.
  const client = {
    getState: () => state,
    getGeneration: () => 1,
    getLastConnectedAt: () => 1_000,
    getReconnectAttempt: () => 0,
    sendRequest,
    onStateChange: () => () => {}
  } as unknown as RpcClient
  return { client, sendRequest }
}

const DISPATCH_SOURCE = {
  kind: 'sender' as const,
  party: { address: 'dispatch:ctx_296824566cf6', terminalHandle: null, orcaSessionId: null },
  messageIds: [] as const
}

describe('openMobileStructuredSessionWithRedirect', () => {
  it('boomerangs a relayed orca-ha worker running --on mac-studio back to directly paired mac-studio', async () => {
    const mac = createMockClient(async (method, params, options) => {
      const execHost = options?.envelope?.executionHost
      if (execHost === 'runtime:env_orca_ha') {
        if (method === 'orchestration.partyLocation' || method === 'orchestration.partyOpen') {
          return {
            ok: true,
            result: {
              location: null,
              pairedServer: 'env_mac_on_ha',
              pairedServerFingerprint: 'fp_mac_studio'
            }
          }
        }
        throw new Error(`unexpected relayed method: ${method}`)
      }
      if (method === 'status.get') {
        return { ok: true, result: { peerFingerprint: 'fp_mac_studio' } }
      }
      if (method === 'orchestration.partyLocation' || method === 'orchestration.partyOpen') {
        return {
          ok: true,
          result: {
            location: { kind: 'chat', sessionId: 'sess-worker-1', worktreeId: 'wt-auk' }
          }
        }
      }
      if (method === 'session.tabs.list') {
        return {
          ok: true,
          result: {
            tabs: [
              {
                type: 'agent-session',
                id: 'tab-1',
                sessionId: 'sess-worker-1',
                agent: 'antigravity'
              }
            ]
          }
        }
      }
      if (method === 'session.tabs.activate') {
        return { ok: true, result: { worktree: 'wt-auk', tabs: [] } }
      }
      throw new Error(`unexpected mac method: ${method} (${JSON.stringify(params)})`)
    })

    const orcaHaClient = serverRouteRpcClient(mac.client, 'runtime:env_orca_ha')
    const outcome = await openMobileStructuredSessionWithRedirect({
      client: orcaHaClient,
      source: DISPATCH_SOURCE,
      current: () => true,
      deadline: REDIRECT_DEADLINE,
      hostContext: {
        hostId: 'host_mac',
        executionHost: 'runtime:env_orca_ha',
        getAllClients: () => [{ hostId: 'host_mac', client: mac.client }]
      }
    })

    expect(outcome).toEqual({
      worktreeId: 'wt-auk',
      paneKey: chatPaneKey('sess-worker-1'),
      resolvedHost: { hostId: 'host_mac' }
    })
  })

  it('redirects from directly paired orca-ha to directly paired mac-studio by peerFingerprint', async () => {
    const orcaHa = createMockClient(async (method) => {
      if (method === 'orchestration.partyLocation' || method === 'orchestration.partyOpen') {
        return {
          ok: true,
          result: {
            location: null,
            pairedServer: 'env_mac_on_ha',
            pairedServerFingerprint: 'fp_mac_studio'
          }
        }
      }
      throw new Error(`unexpected orca-ha method: ${method}`)
    })
    const mac = createMockClient(async (method) => {
      if (method === 'status.get') {
        return { ok: true, result: { peerFingerprint: 'fp_mac_studio' } }
      }
      if (method === 'orchestration.partyLocation' || method === 'orchestration.partyOpen') {
        return {
          ok: true,
          result: {
            location: { kind: 'chat', sessionId: 'sess-worker-2', worktreeId: 'wt-auk' }
          }
        }
      }
      if (method === 'session.tabs.list') {
        return {
          ok: true,
          result: {
            tabs: [
              { type: 'agent-session', id: 'tab-2', sessionId: 'sess-worker-2', agent: 'claude' }
            ]
          }
        }
      }
      if (method === 'session.tabs.activate') {
        return { ok: true, result: { worktree: 'wt-auk', tabs: [] } }
      }
      throw new Error(`unexpected mac method: ${method}`)
    })

    const outcome = await openMobileStructuredSessionWithRedirect({
      client: orcaHa.client,
      source: DISPATCH_SOURCE,
      current: () => true,
      deadline: REDIRECT_DEADLINE,
      hostContext: {
        hostId: 'host_orca_ha',
        getAllClients: () => [
          { hostId: 'host_orca_ha', client: orcaHa.client },
          { hostId: 'host_mac', client: mac.client }
        ]
      }
    })

    expect(outcome).toEqual({
      worktreeId: 'wt-auk',
      paneKey: chatPaneKey('sess-worker-2'),
      resolvedHost: { hostId: 'host_mac' }
    })
  })

  it('routes direct host -> relayed paired server when the target server is not directly paired', async () => {
    const mac = createMockClient(async (method, _params, options) => {
      const execHost = options?.envelope?.executionHost
      if (!execHost) {
        if (method === 'orchestration.partyLocation' || method === 'orchestration.partyOpen') {
          return {
            ok: true,
            result: {
              location: null,
              pairedServer: 'env_orca_ha',
              pairedServerFingerprint: 'fp_orca_ha'
            }
          }
        }
        if (method === 'mobileRelay.hosts.list') {
          return {
            ok: true,
            result: {
              hosts: [
                {
                  hostId: 'runtime:env_orca_ha',
                  label: 'orca-ha',
                  health: 'connected',
                  relay: 'ready'
                }
              ]
            }
          }
        }
        throw new Error(`unexpected direct method: ${method}`)
      }
      if (execHost === 'runtime:env_orca_ha') {
        if (method === 'orchestration.partyLocation' || method === 'orchestration.partyOpen') {
          return {
            ok: true,
            result: {
              location: { kind: 'chat', sessionId: 'sess-ha-1', worktreeId: 'wt-ha' }
            }
          }
        }
        if (method === 'session.tabs.list') {
          return {
            ok: true,
            result: {
              tabs: [
                { type: 'agent-session', id: 'tab-ha', sessionId: 'sess-ha-1', agent: 'codex' }
              ]
            }
          }
        }
        if (method === 'session.tabs.activate') {
          return { ok: true, result: { worktree: 'wt-ha', tabs: [] } }
        }
      }
      throw new Error(`unexpected rpc ${String(execHost)} ${method}`)
    })

    const outcome = await openMobileStructuredSessionWithRedirect({
      client: mac.client,
      source: DISPATCH_SOURCE,
      current: () => true,
      deadline: REDIRECT_DEADLINE,
      hostContext: {
        hostId: 'host_mac',
        getAllClients: () => [{ hostId: 'host_mac', client: mac.client }]
      }
    })

    expect(outcome).toEqual({
      worktreeId: 'wt-ha',
      paneKey: chatPaneKey('sess-ha-1'),
      resolvedHost: { hostId: 'host_mac', executionHost: 'runtime:env_orca_ha' }
    })
  })

  it('redirects 3-host relayed -> relayed by matching peerFingerprint across ready relayed servers', async () => {
    const mac = createMockClient(async (method, _params, options) => {
      const execHost = options?.envelope?.executionHost
      if (!execHost) {
        if (method === 'status.get') {
          return { ok: true, result: { peerFingerprint: 'fp_mac_studio' } }
        }
        if (method === 'mobileRelay.hosts.list') {
          return {
            ok: true,
            result: {
              hosts: [
                {
                  hostId: 'runtime:env_orca_ha',
                  label: 'orca-ha',
                  health: 'connected',
                  relay: 'ready'
                },
                {
                  hostId: 'runtime:env_server_c',
                  label: 'server-c',
                  health: 'connected',
                  relay: 'ready'
                }
              ]
            }
          }
        }
        throw new Error(`unexpected direct method: ${method}`)
      }
      if (
        execHost === 'runtime:env_orca_ha' &&
        (method === 'orchestration.partyLocation' || method === 'orchestration.partyOpen')
      ) {
        return {
          ok: true,
          result: {
            location: null,
            pairedServer: 'env_c_on_ha',
            pairedServerFingerprint: 'fp_server_c'
          }
        }
      }
      if (execHost === 'runtime:env_server_c') {
        if (method === 'status.get') {
          return { ok: true, result: { peerFingerprint: 'fp_server_c' } }
        }
        if (method === 'orchestration.partyLocation' || method === 'orchestration.partyOpen') {
          return {
            ok: true,
            result: {
              location: { kind: 'chat', sessionId: 'sess-c', worktreeId: 'wt-c' }
            }
          }
        }
        if (method === 'session.tabs.list') {
          return {
            ok: true,
            result: {
              tabs: [{ type: 'agent-session', id: 'tab-c', sessionId: 'sess-c', agent: 'claude' }]
            }
          }
        }
        if (method === 'session.tabs.activate') {
          return { ok: true, result: { worktree: 'wt-c', tabs: [] } }
        }
      }
      throw new Error(`unexpected rpc ${String(execHost)} ${method}`)
    })

    const orcaHaClient = serverRouteRpcClient(mac.client, 'runtime:env_orca_ha')
    const outcome = await openMobileStructuredSessionWithRedirect({
      client: orcaHaClient,
      source: DISPATCH_SOURCE,
      current: () => true,
      deadline: REDIRECT_DEADLINE,
      hostContext: {
        hostId: 'host_mac',
        executionHost: 'runtime:env_orca_ha',
        getAllClients: () => [{ hostId: 'host_mac', client: mac.client }]
      }
    })

    expect(outcome).toEqual({
      worktreeId: 'wt-c',
      paneKey: chatPaneKey('sess-c'),
      resolvedHost: { hostId: 'host_mac', executionHost: 'runtime:env_server_c' }
    })
  })

  it('uses another desktop that can relay the fingerprint when the origin relay is offline', async () => {
    const host = { hostId: 'runtime:env_target', label: 'Target', health: 'available' }
    const origin = createMockClient(async (method) => {
      if (method === 'mobileRelay.hosts.list') {
        return { ok: true, result: { hosts: [{ ...host, relay: 'unavailable' }] } }
      }
      return { ok: true, result: { peerFingerprint: 'fp_origin' } }
    })
    const fallback = createMockClient(async (method, _params, options) => {
      if (method === 'mobileRelay.hosts.list') {
        return { ok: true, result: { hosts: [{ ...host, relay: 'ready' }] } }
      }
      return {
        ok: true,
        result: {
          peerFingerprint: options?.envelope?.executionHost ? 'fp_target' : 'fp_fallback'
        }
      }
    })
    await relayHostsFeed(origin.client).readAll()

    const result = await resolveMobilePairedRedirectTarget(
      {
        hostId: 'origin',
        client: origin.client,
        getAllClients: () => [
          { hostId: 'origin', client: origin.client },
          { hostId: 'fallback', client: fallback.client }
        ]
      },
      { kind: 'lookup', pairedServer: 'env_target', peerFingerprint: 'fp_target' },
      { current: () => true, deadline: REDIRECT_DEADLINE }
    )

    expect(result).toMatchObject({ hostId: 'fallback', executionHost: 'runtime:env_target' })
  })

  it('enforces a single-hop guard when the redirected host redirects again', async () => {
    const orcaHa = createMockClient(async (method) => {
      if (method === 'orchestration.partyLocation' || method === 'orchestration.partyOpen') {
        return {
          ok: true,
          result: {
            location: null,
            pairedServer: 'env_mac_on_ha',
            pairedServerFingerprint: 'fp_mac_studio'
          }
        }
      }
      throw new Error(`unexpected orca-ha method: ${method}`)
    })
    const mac = createMockClient(async (method) => {
      if (method === 'status.get') {
        return { ok: true, result: { peerFingerprint: 'fp_mac_studio' } }
      }
      if (method === 'orchestration.partyLocation' || method === 'orchestration.partyOpen') {
        return {
          ok: true,
          result: {
            location: null,
            pairedServer: 'env_ha_on_mac',
            pairedServerFingerprint: 'fp_orca_ha'
          }
        }
      }
      throw new Error(`unexpected mac method: ${method}`)
    })

    const outcome = await openMobileStructuredSessionWithRedirect({
      client: orcaHa.client,
      source: DISPATCH_SOURCE,
      current: () => true,
      deadline: REDIRECT_DEADLINE,
      hostContext: {
        hostId: 'host_orca_ha',
        getAllClients: () => [
          { hostId: 'host_orca_ha', client: orcaHa.client },
          { hostId: 'host_mac', client: mac.client }
        ]
      }
    })

    expect(outcome).toMatchObject({ failure: { reason: 'unknown' } })
    expect(
      orcaHa.sendRequest.mock.calls.filter(([method]) => method.startsWith('orchestration.party'))
    ).toHaveLength(1)
    expect(
      mac.sendRequest.mock.calls.filter(([method]) => method.startsWith('orchestration.party'))
    ).toHaveLength(1)
  })
})

describe('openBotItemWorker cross-host navigation', () => {
  it('resolves a remote worker link on a relayed bot item without showing an error toast', async () => {
    const mac = createMockClient(async (method, _params, options) => {
      const execHost = options?.envelope?.executionHost
      if (
        execHost === 'runtime:env_orca_ha' &&
        (method === 'orchestration.partyLocation' || method === 'orchestration.partyOpen')
      ) {
        return {
          ok: true,
          result: {
            location: null,
            pairedServer: 'env_mac_on_ha',
            pairedServerFingerprint: 'fp_mac_studio'
          }
        }
      }
      if (!execHost) {
        if (method === 'status.get') {
          return { ok: true, result: { peerFingerprint: 'fp_mac_studio' } }
        }
        if (method === 'orchestration.partyLocation' || method === 'orchestration.partyOpen') {
          return {
            ok: true,
            result: {
              location: { kind: 'chat', sessionId: 'sess-292', worktreeId: 'wt-auk' }
            }
          }
        }
        if (method === 'session.tabs.list') {
          return {
            ok: true,
            result: {
              tabs: [
                {
                  type: 'agent-session',
                  id: 'tab-292',
                  sessionId: 'sess-292',
                  agent: 'antigravity'
                }
              ]
            }
          }
        }
        if (method === 'session.tabs.activate') {
          return { ok: true, result: { worktree: 'wt-auk', tabs: [] } }
        }
      }
      throw new Error(`unexpected rpc ${String(execHost)} ${method}`)
    })

    const orcaHaClient = serverRouteRpcClient(mac.client, 'runtime:env_orca_ha')
    const open =
      vi.fn<(worker: BotChatTreeWorker, resolvedHost?: MobileResolvedSessionHost) => void>()
    const showToast = vi.fn<(message: string) => void>()

    const worker: BotChatTreeWorker = {
      key: 'ctx_296824566cf6',
      title: 'Investigate & fix mobile running-task link error',
      state: 'running',
      startedAt: 1_000,
      dispatchId: 'ctx_296824566cf6',
      hostId: 'runtime:env_mac_on_ha',
      host: 'remote',
      // Even if a loaded entry had a stale worktreeId, remote workers must resolve via redirect.
      worktreeId: 'wt-stale',
      paneKey: 'chat:stale'
    }

    openBotItemWorker(worker, {
      client: orcaHaClient,
      loaded: [worker],
      open,
      room: () => {},
      current: () => true,
      showToast,
      hostContext: {
        hostId: 'host_mac',
        executionHost: 'runtime:env_orca_ha',
        getAllClients: () => [{ hostId: 'host_mac', client: mac.client }]
      }
    })

    await vi.waitFor(() => {
      expect(open).toHaveBeenCalledTimes(1)
    })
    expect(showToast).not.toHaveBeenCalled()
    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({
        dispatchId: 'ctx_296824566cf6',
        worktreeId: 'wt-auk',
        paneKey: chatPaneKey('sess-292')
      }),
      { hostId: 'host_mac' }
    )
  })
})
