import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RelayOuterError } from '../../../../src/shared/remote-runtime/relay/client/relay-e2ee-link'
import { RelayReconnectController } from '../relay/mobile-relay-reconnect-controller'
import type { RpcClient } from '../rpc/rpc-client-contract'
import type { HostProfile } from '../../host-catalog/host-profile'
import { RpcClientProvider } from './client-context'
import { useHostClient } from './host-client-hooks'

const host: HostProfile = {
  id: 'h',
  name: 'Desk',
  endpoint: 'ws://10.0.0.2:6768',
  deviceToken: 't',
  lastConnected: 0,
  publicKeyB64: ''
}
let dials = 0
let reconnect: RelayReconnectController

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
    getState: () => 'disconnected',
    onStateChange: () => () => {},
    notifyForeground: () => {},
    setHeld: (held) => reconnect.setHeld(held),
    notifyDemand: () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the controller reads only getState and getActivePath
      reconnect.handleDemand({
        getState: () => 'disconnected',
        getActivePath: () => 'lan'
      } as never),
    close: () => {}
  })
}))

// Mirrors MobileEndpointSupervisor.recoverRelay: honor the cooldown, else dial a desktop that answers 4404.
function dialOfflineHost(): void {
  if (reconnect.deferral()) {
    return
  }
  dials += 1
  reconnect.registerFailure(new RelayOuterError(4404))
}

function Screen() {
  useHostClient('h')
  return null
}

let renderer: ReactTestRenderer | undefined
const mount = async (screen: boolean, homeHolds = false) => {
  await act(async () => {
    const children = [
      homeHolds && createElement(Screen, { key: 'home' }),
      screen && createElement(Screen, { key: 'host' })
    ]
    const tree = createElement(RpcClientProvider, null, ...children)
    if (renderer) {
      renderer.update(tree)
    } else {
      renderer = create(tree)
    }
    await vi.advanceTimersByTimeAsync(0)
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  dials = 0
  reconnect = new RelayReconnectController(
    {
      now: Date.now,
      randomBytes: () => new Uint8Array([0x80, 0x00]),
      setTimer: (handler, ms) => setTimeout(handler, ms),
      clearTimer: clearTimeout
    },
    dialOfflineHost
  )
})
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  vi.useRealTimers()
})

it('stops dialing an offline host when its last screen releases it and redials at once on acquire', async () => {
  await mount(true)
  dialOfflineHost()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000)
  })
  expect(dials).toBeGreaterThanOrEqual(3)

  await mount(false)
  const released = dials
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60 * 60_000)
  })
  expect(dials).toBe(released)

  await mount(true)
  expect(dials).toBe(released + 1)
  // Back out and in again inside the 5-15 s cooldown: the new screen still dials at once.
  await mount(false)
  await mount(true)
  expect(dials).toBe(released + 2)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000)
  })
  expect(dials).toBeGreaterThanOrEqual(released + 4)
})

it('redials at once when a screen opens a host Home keeps held in backoff', async () => {
  await mount(false, true)
  dialOfflineHost()
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })
  }
  const passive = dials
  await mount(true, true)
  expect(dials).toBe(passive + 1)
})
