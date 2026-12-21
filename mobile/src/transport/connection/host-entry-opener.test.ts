import { describe, expect, it, vi } from 'vitest'
import type { HostProfile } from '../../host-catalog/host-profile'
import type { RpcClient } from '../rpc/rpc-client-contract'
import type { ConnectionState } from './connection-state'
import { HostClientOpenRegistry } from './host-client-open-registry'
import { HostOpenRetryScheduler } from './host-open-retry-scheduler'

vi.mock('expo-crypto', () => ({
  getRandomBytes: (length: number) => new Uint8Array(length),
  getRandomValues: <T extends Uint8Array>(array: T): T => array.fill(0)
}))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} }
}))
vi.mock('../../notifications/push-registration', () => ({ attachPushRegistration: () => () => {} }))
vi.mock('../../live-activities/live-activity-sync', () => ({
  attachLiveActivityHost: () => () => {}
}))
vi.mock('../../host-descriptors/host-descriptor-recorder', () => ({
  recordHostDescriptorFromStatus: () => {}
}))
vi.mock('./runtime-status-probe', () => ({ startRuntimeStatusProbe: () => () => {} }))
vi.mock('../../host-catalog/host-store', () => ({ loadHosts: async () => [] }))

type FakeSocket = {
  state: ConnectionState
  deviceKeyId: string | null
  listeners: Set<(state: ConnectionState) => void>
}
const socket: FakeSocket = { state: 'connecting', deviceKeyId: null, listeners: new Set() }

vi.mock('./host-logical-client', () => ({
  openHostLogicalClient: (): Partial<RpcClient> => ({
    getState: () => socket.state,
    getAuthenticatedDeviceKeyId: () => socket.deviceKeyId,
    onStateChange: (listener) => (
      socket.listeners.add(listener),
      () => socket.listeners.delete(listener)
    ),
    close: () => {}
  })
}))

const { openHostClientEntry } = await import('./host-entry-opener')

function signIn(deviceKeyId: string | null): void {
  socket.state = 'connected'
  socket.deviceKeyId = deviceKeyId
  for (const listener of socket.listeners) {
    listener('connected')
  }
}

async function openHost(deviceToken: string) {
  socket.state = 'connecting'
  socket.deviceKeyId = null
  socket.listeners.clear()
  const host: HostProfile = {
    id: 'h',
    name: 'Desk',
    endpoint: 'ws://10.0.0.2:6768',
    deviceToken,
    lastConnected: 0,
    publicKeyB64: ''
  }
  const store = new Map()
  const entry = await openHostClientEntry(
    {
      store,
      pendingOpens: new HostClientOpenRegistry(),
      pendingAcquisitions: new Map([['h', 1]]),
      primedHosts: new Map([['h', host]]),
      previouslyConnectedHosts: new Set(),
      retryScheduler: new HostOpenRetryScheduler({ canRetry: () => false, open: () => {} }),
      notifyHostState: () => {},
      notifyAllHosts: () => {}
    },
    'h'
  )
  return () => entry?.clientId
}

describe('openHostClientEntry client id', () => {
  it('names a freshly paired phone by the device key its socket signed in with', async () => {
    const clientId = await openHost('pairing-ticket')
    signIn('device-1')
    expect(clientId()).toBe('device-1')
  })

  it('names a migrated row by its device id before the socket signs in', async () => {
    const clientId = await openHost('migrated:device-1')
    expect(clientId()).toBe('device-1')
  })

  it('keeps the bearer token when the socket signed in with it', async () => {
    const clientId = await openHost('raw-bearer-token')
    signIn(null)
    expect(clientId()).toBe('raw-bearer-token')
  })
})
