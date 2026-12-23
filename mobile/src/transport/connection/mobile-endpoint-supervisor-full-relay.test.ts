import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RelayOuterError } from '../../../../src/shared/remote-runtime/relay/client/relay-e2ee-link'
import { connectivityHandoffs } from './connectivity-handoff'
import { MobileEndpointSupervisor } from './mobile-endpoint-supervisor'
import {
  FakeLogicalClient,
  FakeRelaySession,
  dependencies,
  host,
  relay
} from './mobile-endpoint-supervisor-test-fakes'

vi.mock('../../host-credentials/pairing-keychain', () => ({
  deletePairingKeychainItem: vi.fn(),
  readPairingKeychainItem: vi.fn(),
  writePairingKeychainItem: vi.fn()
}))
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

// Connected, but nothing arrives any more: every network change is worth a spare.
class SilentRelayClient extends FakeLogicalClient {
  getLastInboundAt = () => 1_000
}

it('keeps the wait after a full relay (4429) refuses the spare, however often the network switches', async () => {
  const switchNetwork = (type: string) => {
    connectivityHandoffs.note({ isConnected: true, isInternetReachable: true, type })
    supervisor.nudge('network-change')
  }
  const logical = new SilentRelayClient('connected', 'relay')
  const dialedAt: number[] = []
  const openRelay = vi.fn(() => {
    dialedAt.push(Date.now())
    return new FakeRelaySession('disconnected', new RelayOuterError(4429))
  })
  const supervisor = new MobileEndpointSupervisor(
    logical,
    host.id,
    relay,
    dependencies({ openRelay, directUnavailable: true })
  )
  connectivityHandoffs.note({ isConnected: true, isInternetReachable: true, type: 'WIFI' })
  await supervisor.start()
  try {
    // A real handoff every 11 s for 11 minutes: enough quiet before each for a spare.
    for (let i = 0; i < 60; i++) {
      switchNetwork(i % 2 ? 'WIFI' : 'CELLULAR')
      await vi.advanceTimersByTimeAsync(11_000)
    }
    expect(logical.getState()).toBe('connected')
    const waits = dialedAt.slice(1).map((at, i) => at - dialedAt[i]!)
    // The wait doubles from 2.5-5 s to 30-60 s, so the late ones span at least three switches.
    expect(waits.length).toBeGreaterThan(5)
    expect(Math.min(...waits.slice(5))).toBeGreaterThanOrEqual(30_000)
  } finally {
    supervisor.stop()
  }
})
