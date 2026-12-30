import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { MobileRelayCredentialBundle } from '../../host-credentials/mobile-relay-credential-bundle'
import { MobileEndpointSupervisor } from './mobile-endpoint-supervisor'
import type { MobileEndpointSupervisorDependencies } from './mobile-endpoint-supervisor-contract'
import type { ConnectionLogSink } from '../../diagnostics/connection/connection-log-types'
import {
  FakeLogicalClient,
  FakeRelaySession,
  bundle,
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

type OpenRelayFn = MobileEndpointSupervisorDependencies['openRelay']
type OpenRelay = Mock<OpenRelayFn>

type Harness = {
  logical: FakeLogicalClient
  supervisor: MobileEndpointSupervisor
  openRelay: OpenRelay
  onLog: Mock<ConnectionLogSink>
  started: Promise<void>
  releaseKeychain: () => void
}

// Off the home network: the direct client redials a Tailscale address that never answers, and the
// cold-start read misses, so recovery re-reads the keychain under the mutex. While that read is
// pending, direct starts its next dial and the grace timer queues a forced race behind the read.
async function queueRaceBehindKeychainRead(
  openRelay: OpenRelay = vi.fn<OpenRelayFn>(() => new FakeRelaySession('connected'))
): Promise<Harness> {
  const logical = new FakeLogicalClient('reconnecting', 'tailscale')
  let release: (value: MobileRelayCredentialBundle) => void = () => {}
  const readBundle = vi
    .fn<() => Promise<MobileRelayCredentialBundle | null>>()
    .mockResolvedValueOnce(null)
    .mockImplementationOnce(
      () => new Promise<MobileRelayCredentialBundle>((resolve) => (release = resolve))
    )
    .mockResolvedValue(bundle)
  const onLog = vi.fn<ConnectionLogSink>()
  const supervisor = new MobileEndpointSupervisor(
    logical,
    host.id,
    relay,
    dependencies({
      readBundle,
      openRelay,
      onLog,
      directPath: 'tailscale',
      lastGoodPathWasDirectHere: vi.fn(async () => false)
    })
  )
  const started = supervisor.start()
  await vi.advanceTimersByTimeAsync(0)
  expect(readBundle).toHaveBeenCalledTimes(2)
  logical.publishState('connecting')
  await vi.advanceTimersByTimeAsync(2_500)
  return {
    logical,
    supervisor,
    openRelay,
    onLog,
    started,
    releaseKeychain: () => release(bundle)
  }
}

describe('direct-grace race queued behind relay recovery', () => {
  afterEach(() => vi.useRealTimers())

  it('resumes Relay when a cancelled keychain read reports a miss after foregrounding', async () => {
    vi.useFakeTimers()
    const logical = new FakeLogicalClient('reconnecting', 'lan')
    let finishRead: () => void = () => {}
    const pendingRead = new Promise<null>((resolve) => {
      finishRead = () => resolve(null)
    })
    const readBundle = vi
      .fn<() => Promise<MobileRelayCredentialBundle | null>>()
      .mockResolvedValueOnce(null)
      .mockReturnValueOnce(pendingRead)
      .mockResolvedValue(bundle)
    const supervisor = new MobileEndpointSupervisor(
      logical,
      host.id,
      relay,
      dependencies({ readBundle, directUnavailable: true })
    )
    try {
      const started = supervisor.start()
      await vi.advanceTimersByTimeAsync(0)
      supervisor.setForeground(false)
      supervisor.setForeground(true)
      finishRead()
      await started
      await vi.advanceTimersByTimeAsync(0)

      expect(logical.getActivePath()).toBe('relay')
      expect(logical.getState()).toBe('connected')
    } finally {
      supervisor.stop()
    }
  })

  it('dials Relay once an operation that skipped its dial releases the mutex', async () => {
    vi.useFakeTimers()
    const { logical, supervisor, openRelay, started, releaseKeychain } =
      await queueRaceBehindKeychainRead()
    try {
      releaseKeychain()
      await started
      await vi.advanceTimersByTimeAsync(0)

      expect(openRelay).toHaveBeenCalledTimes(1)
      expect(logical.getActivePath()).toBe('relay')
      expect(logical.getState()).toBe('connected')
    } finally {
      supervisor.stop()
    }
  })

  it('drops the queued race when the supervisor stops mid-operation', async () => {
    vi.useFakeTimers()
    const { supervisor, openRelay, started, releaseKeychain } = await queueRaceBehindKeychainRead()
    supervisor.stop()
    releaseKeychain()
    await started
    await vi.advanceTimersByTimeAsync(10_000)
    expect(openRelay).not.toHaveBeenCalled()
  })
})

describe('retained Relay probe racing a replacement', () => {
  afterEach(() => vi.useRealTimers())

  async function startRetainedRelay(openRelay: OpenRelay) {
    vi.useFakeTimers()
    let inbound = Date.now()
    let notifyInbound: (() => void) | undefined
    const logical = Object.assign(new FakeLogicalClient('connected', 'relay'), {
      getLastInboundAt: () => inbound,
      onInbound: (listener: () => void) => {
        notifyInbound = listener
        return () => {
          notifyInbound = undefined
        }
      }
    })
    const supervisor = new MobileEndpointSupervisor(
      logical,
      host.id,
      relay,
      dependencies({
        openRelay,
        randomBytes: (length) => new Uint8Array(length).fill(255),
        directUnavailable: true
      })
    )
    await supervisor.start()
    return {
      logical,
      supervisor,
      answer() {
        inbound = Date.now()
        notifyInbound?.()
      }
    }
  }

  it('keeps a Relay answering after 600ms but races immediately after a frozen grace timer', async () => {
    const openRelay = vi.fn<OpenRelayFn>(() => new FakeRelaySession('connected'))
    const { supervisor, logical, answer } = await startRetainedRelay(openRelay)
    try {
      supervisor.setForeground(false)
      await vi.advanceTimersByTimeAsync(5_000)
      supervisor.setForeground(true)
      await vi.advanceTimersByTimeAsync(600)
      answer()
      await vi.advanceTimersByTimeAsync(1_000)
      expect(openRelay).not.toHaveBeenCalled()
      expect(logical.getGeneration()).toBe(1)

      supervisor.setForeground(false)
      vi.setSystemTime(Date.now() + 35_000)
      supervisor.setForeground(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(logical.getGeneration()).toBe(2)
      expect(logical.getState()).toBe('connected')
    } finally {
      supervisor.stop()
    }
  })
})
