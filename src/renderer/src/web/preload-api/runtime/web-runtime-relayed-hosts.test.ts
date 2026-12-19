import { beforeEach, describe, expect, it, vi } from 'vitest'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/relay/mobile-desktop-relay-contract'

const mocks = vi.hoisted(() => ({
  clientCall: vi.fn(),
  clientSubscribe: vi.fn(),
  updateEnvironmentFromResponse: vi.fn(),
  statusSnapshots: new Array<{
    environmentId: string
    verification: string
    retired?: boolean
    status?: { runtimeId: string; capabilities?: string[] }
  }>(),
  activeEnvironment: {
    id: 'env-ha',
    name: 'orca-ha',
    runtimeId: 'rt-ha',
    createdAt: 1,
    pairingRevision: 1
  }
}))

vi.mock('../../runtime/client/web-runtime-session', () => ({
  webRuntimeState: { activeEnvironment: mocks.activeEnvironment },
  manuallyDisconnectedEnvironmentIds: new Set<string>(),
  manuallyDisconnectedResponse: () => ({
    id: 'disconnected',
    ok: false,
    error: { code: 'runtime_manually_disconnected', message: 'disconnected' }
  }),
  requireActiveEnvironment: () => mocks.activeEnvironment,
  requireActiveEnvironmentOrNull: () => mocks.activeEnvironment,
  resolveEnvironment: (selector: string) => {
    if (selector !== mocks.activeEnvironment.id) {
      throw new Error(`Unknown environment: ${selector}`)
    }
    return mocks.activeEnvironment
  },
  getClientForEnvironment: () => ({
    connectionEpoch: 1,
    call: mocks.clientCall,
    subscribe: mocks.clientSubscribe
  }),
  readWebRuntimeStatusSnapshots: () => mocks.statusSnapshots,
  subscribeWebRuntimeStatus: () => () => {},
  closeActiveRuntimeClients: () => {},
  disconnectActiveRuntimeEnvironment: () => {},
  removeActiveRuntimeEnvironment: () => {},
  observeWebRuntimeStatus: vi.fn(),
  runtimeCallQueuePool: {
    enqueue: async (_key: string, _method: string, fn: () => Promise<unknown>) => await fn()
  },
  updateEnvironmentFromResponse: mocks.updateEnvironmentFromResponse
}))

const { createRuntimeEnvironmentsApi } = await import('./web-runtime-environments-api')

describe('web runtimeEnvironments relayed paired servers', () => {
  const relayedSelector = toRelayedWslHostEnvironmentId({
    pairedEnvironmentId: 'env-ha',
    hostEnvironmentId: 'env-mac'
  })

  beforeEach(() => {
    mocks.clientCall.mockReset()
    mocks.clientSubscribe.mockReset()
    mocks.updateEnvironmentFromResponse.mockReset()
    mocks.statusSnapshots = [
      {
        environmentId: 'env-ha',
        verification: 'verified',
        status: {
          runtimeId: 'rt-ha',
          capabilities: [RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY]
        }
      }
    ]
  })

  it('lists paired remote servers via mobileRelay.hosts.list and drops circular self-loops', async () => {
    mocks.clientCall.mockResolvedValue({
      id: '1',
      ok: true,
      result: {
        hosts: [
          {
            hostId: 'runtime:env-mac',
            label: 'mac-studio',
            relay: 'ready',
            installationId: 'inst-mac',
            runtimeId: 'rt-mac'
          },
          {
            hostId: 'runtime:env-self',
            label: 'orca-ha',
            relay: 'ready',
            installationId: 'inst-ha',
            runtimeId: 'rt-ha'
          }
        ]
      }
    })
    const api = createRuntimeEnvironmentsApi()
    const result = await api.listRelayedWslHosts?.()
    expect(result).toEqual([
      {
        pairedEnvironmentId: 'env-ha',
        hosts: [
          {
            environmentId: relayedSelector,
            pairedEnvironmentId: 'env-ha',
            pairedName: 'orca-ha',
            label: 'mac-studio',
            distro: '',
            pairedServer: true,
            relay: 'ready',
            installationId: 'inst-mac',
            runtimeId: 'rt-mac'
          }
        ]
      }
    ])
  })

  it('forwards relayed RPC calls with executionHost and does not overwrite primary runtimeId', async () => {
    mocks.clientCall.mockResolvedValue({
      id: '2',
      ok: true,
      result: { bots: [{ id: 'bot-1', name: 'Mac Bot' }] },
      _meta: { runtimeId: 'rt-mac' }
    })
    const api = createRuntimeEnvironmentsApi()
    const response = await api.call({
      selector: relayedSelector,
      method: 'bots.list',
      params: undefined
    })
    expect(response.ok).toBe(true)
    expect(mocks.clientCall).toHaveBeenCalledWith(
      'bots.list',
      undefined,
      expect.objectContaining({ executionHost: 'runtime:env-mac' })
    )
    expect(mocks.updateEnvironmentFromResponse).not.toHaveBeenCalled()
  })

  it('forwards relayed subscriptions with executionHost for layout.subscribe and live bot/chat updates', async () => {
    mocks.clientSubscribe.mockResolvedValue({
      unsubscribe: vi.fn(),
      sendBinary: vi.fn()
    })
    const api = createRuntimeEnvironmentsApi()
    await api.subscribe(
      {
        selector: relayedSelector,
        method: 'layout.subscribe',
        params: {}
      },
      { onResponse: vi.fn() }
    )
    expect(mocks.clientSubscribe).toHaveBeenCalledWith(
      'layout.subscribe',
      {},
      expect.any(Object),
      expect.objectContaining({ executionHost: 'runtime:env-mac' })
    )

    await api.subscribe(
      {
        selector: relayedSelector,
        method: 'agentSession.subscribe',
        params: { sessionId: 'sess-1' }
      },
      { onResponse: vi.fn() }
    )
    expect(mocks.clientSubscribe).toHaveBeenCalledWith(
      'agentSession.subscribe',
      { sessionId: 'sess-1' },
      expect.any(Object),
      expect.objectContaining({ executionHost: 'runtime:env-mac' })
    )
  })

  it('routes agentSession.history and agentSession.send calls to the relayed host via executionHost', async () => {
    mocks.clientCall
      .mockResolvedValueOnce({
        id: '3',
        ok: true,
        result: { messages: [{ id: 'm1', role: 'assistant', text: 'Hello from mac-studio' }] },
        _meta: { runtimeId: 'rt-mac' }
      })
      .mockResolvedValueOnce({
        id: '4',
        ok: true,
        result: { accepted: true },
        _meta: { runtimeId: 'rt-mac' }
      })
    const api = createRuntimeEnvironmentsApi()

    const history = await api.call({
      selector: relayedSelector,
      method: 'agentSession.history',
      params: { sessionId: 'sess-1' }
    })
    expect(history.ok).toBe(true)
    expect(mocks.clientCall).toHaveBeenNthCalledWith(
      1,
      'agentSession.history',
      { sessionId: 'sess-1' },
      expect.objectContaining({ executionHost: 'runtime:env-mac' })
    )

    const send = await api.call({
      selector: relayedSelector,
      method: 'agentSession.send',
      params: { sessionId: 'sess-1', text: 'Ping relayed bot' }
    })
    expect(send.ok).toBe(true)
    expect(mocks.clientCall).toHaveBeenNthCalledWith(
      2,
      'agentSession.send',
      { sessionId: 'sess-1', text: 'Ping relayed bot' },
      expect.objectContaining({ executionHost: 'runtime:env-mac' })
    )
    expect(mocks.updateEnvironmentFromResponse).not.toHaveBeenCalled()
  })
})
