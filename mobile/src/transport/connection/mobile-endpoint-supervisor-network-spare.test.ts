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

const networkIs = (type: string) =>
  connectivityHandoffs.note({ isConnected: true, isInternetReachable: true, type })

// The network changes under a silent Relay session, and the spare has been dialed.
async function dialSpare(
  overrides: Parameters<typeof dependencies>[0]
): Promise<{ logical: SilentRelayClient; supervisor: MobileEndpointSupervisor }> {
  const logical = new SilentRelayClient('connected', 'relay')
  const supervisor = new MobileEndpointSupervisor(
    logical,
    host.id,
    relay,
    dependencies({ directUnavailable: true, ...overrides })
  )
  networkIs('WIFI')
  await supervisor.start()
  networkIs('CELLULAR')
  supervisor.nudge('network-change')
  await vi.advanceTimersByTimeAsync(500)
  return { logical, supervisor }
}

it('asks no director for a failed spare, so the real reconnect starts when the old session ends', async () => {
  const openRelay = vi
    .fn(() => new FakeRelaySession('connected'))
    .mockImplementationOnce(() => new FakeRelaySession('disconnected', new RelayOuterError(1006)))
  // A director that does not answer on the network that is still coming up.
  const resolveRelay = vi.fn(() => new Promise<never>(() => {}))
  const { logical, supervisor } = await dialSpare({ openRelay, resolveRelay })
  try {
    expect(openRelay).toHaveBeenCalledTimes(1)
    expect(resolveRelay).not.toHaveBeenCalled()
    logical.publishState('disconnected')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(logical.getState()).toBe('connected')
  } finally {
    supervisor.stop()
  }
})

it('uses a spare that is already signed in when the old session ends', async () => {
  const spare = Object.assign(new FakeRelaySession('connected'), {
    getResumeConfirmation: () => null,
    whenResumeConfirmed: () => new Promise<null>(() => {})
  })
  const openRelay = vi.fn(() => spare)
  const { logical, supervisor } = await dialSpare({ openRelay })
  try {
    expect(logical.migrateTo).not.toHaveBeenCalled()
    logical.publishState('disconnected')
    await vi.advanceTimersByTimeAsync(0)
    expect(logical.getState()).toBe('connected')
    expect(openRelay).toHaveBeenCalledTimes(1)
    expect(spare.close).not.toHaveBeenCalled()
  } finally {
    supervisor.stop()
  }
})

it('leaves the recovery after "computer not connected" as it is without a spare', async () => {
  const dialedAt: number[] = []
  const openRelay = vi.fn(() => {
    dialedAt.push(Date.now())
    return dialedAt.length === 1
      ? new FakeRelaySession('connected', new RelayOuterError(1006))
      : new FakeRelaySession('disconnected', new RelayOuterError(4404))
  })
  const resolveRelay = vi.fn(async () => relay)
  const logical = new SilentRelayClient('disconnected', 'relay')
  const supervisor = new MobileEndpointSupervisor(
    logical,
    host.id,
    relay,
    dependencies({
      openRelay,
      resolveRelay,
      directUnavailable: true,
      randomBytes: (length) => new Uint8Array(length).fill(0xff)
    })
  )
  networkIs('WIFI')
  await supervisor.start()
  try {
    await vi.advanceTimersByTimeAsync(11_000)
    networkIs('CELLULAR')
    supervisor.nudge('network-change')
    await vi.advanceTimersByTimeAsync(8_000)
    const endedAt = Date.now()
    logical.publishState('disconnected')
    await vi.advanceTimersByTimeAsync(9_000)
    expect(resolveRelay).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(22_000)
    // At full jitter: one dial at once, then after 10 s and 20 s more.
    const recovery = dialedAt.filter((at) => at >= endedAt)
    expect(recovery.map((at) => Math.round((at - endedAt) / 1_000))).toEqual([0, 10, 30])
  } finally {
    supervisor.stop()
  }
})

it('starts the real recovery clean when the session ends just as its spare fails', async () => {
  const openRelay = vi
    .fn(() => new FakeRelaySession('disconnected', new RelayOuterError(4404)))
    .mockImplementationOnce(() => new FakeRelaySession('connected', new RelayOuterError(1006)))
  const resolveRelay = vi.fn(async () => relay)
  const logical = new SilentRelayClient('disconnected', 'relay')
  const supervisor = new MobileEndpointSupervisor(
    logical,
    host.id,
    relay,
    dependencies({
      openRelay,
      resolveRelay,
      directUnavailable: true,
      onLog: ({ code }) => {
        // The spare's refusal is known but not booked yet.
        if (code === 'relay-dial-failed' && logical.getState() === 'connected') {
          logical.publishState('disconnected')
        }
      }
    })
  )
  networkIs('WIFI')
  await supervisor.start()
  try {
    await vi.advanceTimersByTimeAsync(11_000)
    networkIs('CELLULAR')
    supervisor.nudge('network-change')
    await vi.advanceTimersByTimeAsync(600)
    // The first dial, the spare, and the recovery's own dial at once.
    expect(openRelay).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(11_000)
    expect(resolveRelay).toHaveBeenCalledTimes(1)
  } finally {
    supervisor.stop()
  }
})

it('opens no spare when a change while inactive was just checked', async () => {
  const openRelay = vi.fn(() => new FakeRelaySession('connected'))
  const logical = new SilentRelayClient('connected', 'relay')
  const supervisor = new MobileEndpointSupervisor(
    logical,
    host.id,
    relay,
    dependencies({ openRelay, directUnavailable: true })
  )
  await supervisor.start()
  try {
    supervisor.setForeground(false)
    supervisor.nudge('network-change')
    await vi.advanceTimersByTimeAsync(100)
    supervisor.setForeground(true, false)
    await vi.advanceTimersByTimeAsync(160)
    supervisor.nudge('network-change')
    await vi.advanceTimersByTimeAsync(9_000)
    expect(openRelay).not.toHaveBeenCalled()
    expect(logical.getGeneration()).toBe(1)
  } finally {
    supervisor.stop()
  }
})

it('keeps the wait after a full relay (4429) refuses the spare, however often the network switches', async () => {
  const switchNetwork = (type: string) => {
    networkIs(type)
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
  networkIs('WIFI')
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
