import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RpcClient } from '../rpc/rpc-client-contract'
import type { HostProfile } from '../../host-catalog/host-profile'
import type * as HostBotsLifetime from '../../bots/host-bots-lifetime'
import { RpcClientProvider } from './client-context'
import { useForceReconnect, useHostClient } from './host-client-hooks'

const host: HostProfile = {
  id: 'h',
  name: 'Desk',
  endpoint: 'ws://10.0.0.2:6768',
  deviceToken: 't',
  lastConnected: 0,
  publicKeyB64: ''
}

const released = vi.hoisted(() => vi.fn())
vi.mock('../../bots/host-bots-lifetime', async (original) => ({
  ...(await original<typeof HostBotsLifetime>()),
  releaseHostBotsClient: released
}))
vi.mock('react-native', () => ({
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) }
}))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} }
}))
vi.mock('../../notifications/push-registration', () => ({ attachPushRegistration: () => () => {} }))
vi.mock('./runtime-status-probe', () => ({ startRuntimeStatusProbe: () => () => {} }))
vi.mock('../../host-catalog/host-store', () => ({ loadHosts: async () => [host] }))
vi.mock('../../diagnostics/connection/connection-revival-triggers', () => ({
  subscribeConnectionRevivalTriggers: () => () => {}
}))
vi.mock('./host-logical-client', () => ({
  openHostLogicalClient: (): Partial<RpcClient> => ({
    getState: () => 'connected',
    getLastConnectedAt: () => 1,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    setHeld: () => {},
    notifyDemand: () => {},
    close: () => {}
  })
}))

let reconnect: ((hostId: string) => unknown) | null = null

function Screen() {
  useHostClient('h')
  reconnect = useForceReconnect()
  return null
}

let renderer: ReactTestRenderer | undefined

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(async () => {
  await act(async () => renderer?.unmount())
  renderer = undefined
  reconnect = null
  released.mockReset()
  vi.useRealTimers()
})

it("a forced reconnect releases the host's bots client before the replacement opens", async () => {
  await act(async () => {
    renderer = create(createElement(RpcClientProvider, null, createElement(Screen)))
    await vi.advanceTimersByTimeAsync(0)
  })
  released.mockClear()
  await act(async () => {
    await reconnect?.('h')
    await vi.advanceTimersByTimeAsync(0)
  })
  expect(released).toHaveBeenCalledWith('h')
})
