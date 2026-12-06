import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HostProfile } from '../../host-catalog/host-profile'
import type { RpcClient } from '../rpc/rpc-client-contract'
import type { ConnectionState } from './connection-state'
import { RpcClientProvider } from './client-context'
import { useHostClient, usePrimeHosts } from './host-client-hooks'
import { createStableLogicalRpcClient } from './stable-logical-rpc-client'

const host: HostProfile = {
  id: 'h',
  name: 'Desk',
  endpoint: 'ws://10.0.0.2:6768',
  deviceToken: 'bearer-token',
  lastConnected: 0,
  publicKeyB64: ''
}

type FakeSession = {
  state: ConnectionState
  deviceKeyId: string | null
  listeners: Set<(state: ConnectionState) => void>
  client: RpcClient
}

function makeSession(initialState: ConnectionState, deviceKeyId: string | null): FakeSession {
  const session: FakeSession = {
    state: initialState,
    deviceKeyId,
    listeners: new Set(),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub populated immediately below
    client: {} as RpcClient
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RpcClient surface exercised by StableLogicalRpcClient and RpcClientProvider
  session.client = {
    getState: () => session.state,
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => (session.state === 'connected' ? Date.now() : null),
    getAuthenticatedDeviceKeyId: () => session.deviceKeyId,
    isDeviceKeyAuthenticated: () => session.deviceKeyId !== null,
    onStateChange: (listener: (state: ConnectionState) => void) => {
      session.listeners.add(listener)
      return () => session.listeners.delete(listener)
    },
    subscribe: () => () => {},
    sendRequest: () => Promise.resolve({ id: 1, result: {} }),
    updateTerminalSubscriptionViewport: () => {},
    notifyForeground: () => {},
    close: () => {
      session.state = 'disconnected'
    }
  } as unknown as RpcClient
  return session
}

let logicalFactory: () => RpcClient = () => {
  throw new Error('logicalFactory not configured')
}

vi.mock('react-native', () => ({
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) }
}))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} }
}))
vi.mock('../../notifications/push-registration', () => ({ attachPushRegistration: () => () => {} }))
vi.mock('../../host-descriptors/host-descriptor-recorder', () => ({
  recordHostDescriptorFromStatus: () => {}
}))
vi.mock('./runtime-status-probe', () => ({ startRuntimeStatusProbe: () => () => {} }))
vi.mock('../../host-catalog/host-store', () => ({ loadHosts: async () => [host] }))
vi.mock('../../diagnostics/connection/connection-revival-triggers', () => ({
  subscribeConnectionRevivalTriggers: () => () => {}
}))
vi.mock('./host-logical-client', () => ({
  openHostLogicalClient: () => logicalFactory()
}))

let renderer: ReactTestRenderer | undefined

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
})

describe('useHostClient state invariants', () => {
  it('re-renders with updated clientId when logical client migrates in place while connected', async () => {
    const directBearer = makeSession('connected', null)
    const relayDeviceKey = makeSession('connected', 'device-1')
    const logical = createStableLogicalRpcClient(directBearer.client, 'lan')
    logicalFactory = () => logical

    const observed: Array<{ clientId: string | null; state: ConnectionState; hasClient: boolean }> =
      []
    function Screen() {
      const value = useHostClient('h')
      observed.push({
        clientId: value.clientId,
        state: value.state,
        hasClient: value.client !== null
      })
      return null
    }

    await act(async () => {
      renderer = create(createElement(RpcClientProvider, null, createElement(Screen)))
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(observed.at(-1)).toEqual({
      clientId: 'bearer-token',
      state: 'connected',
      hasClient: true
    })

    // Ensure steady-state React fiber already holds 'connected' before in-place cutover.
    await act(async () => {
      renderer!.update(createElement(RpcClientProvider, null, createElement(Screen)))
    })

    await act(async () => {
      await logical.migrateTo(relayDeviceKey.client, 'relay')
    })

    expect(observed.at(-1)).toEqual({
      clientId: 'device-1',
      state: 'connected',
      hasClient: true
    })
  })

  it('preserves synchronously opened client when acquiring a primed host', async () => {
    const alreadyConnected = makeSession('connected', 'device-1')
    const logical = createStableLogicalRpcClient(alreadyConnected.client, 'lan')
    logicalFactory = () => logical

    let primeFn: ((hosts: HostProfile[]) => void) | null = null
    const observed: Array<{ clientId: string | null; state: ConnectionState; hasClient: boolean }> =
      []

    function Primer() {
      primeFn = usePrimeHosts()
      return null
    }

    function Screen() {
      const value = useHostClient('h')
      observed.push({
        clientId: value.clientId,
        state: value.state,
        hasClient: value.client !== null
      })
      return null
    }

    await act(async () => {
      renderer = create(createElement(RpcClientProvider, null, createElement(Primer)))
    })
    act(() => {
      primeFn?.([host])
    })

    await act(async () => {
      renderer!.update(
        createElement(RpcClientProvider, null, createElement(Primer), createElement(Screen))
      )
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(observed.at(-1)).toEqual({
      clientId: 'device-1',
      state: 'connected',
      hasClient: true
    })
  })
})
