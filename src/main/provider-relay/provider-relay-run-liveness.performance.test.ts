// Perf contract for #54425: startup expires proofs in order across distinct retired daemon starts.
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSessionOwnerProbe } from '../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import type { ProviderRelayRunRecord } from './provider-relay-run-liveness'

vi.mock(
  import('../runtime/agent-session/ownership/agent-session-process-identity-probe'),
  async (original) => ({
    ...(await original()),
    probeAgentSessionProcessIdentity: vi.fn()
  })
)

const DAEMON_PREFIX = 'retired-daemon-'

async function startLivenessChecks() {
  vi.resetModules()
  const { installProviderRelayRoute } = await import('./provider-relay-route')
  const { registerReattachableProviderRelayAgent } =
    await import('./provider-relay-launch-inventory')
  const { providerRelayRunLiveness } = await import('./provider-relay-run-liveness')
  const { probeAgentSessionProcessIdentity } =
    await import('../runtime/agent-session/ownership/agent-session-process-identity-probe')

  vi.useFakeTimers({ now: 10_000, toFake: ['Date', 'performance'] })
  const daemonProbe = vi.fn<() => Promise<AgentSessionOwnerProbe>>()
  daemonProbe.mockResolvedValue({ outcome: 'pid-absent' })
  vi.mocked(probeAgentSessionProcessIdentity).mockImplementation(async ({ identity }) =>
    identity.spawnToken === '' ? daemonProbe() : { outcome: 'pid-absent' }
  )
  registerReattachableProviderRelayAgent('claude', { provider: 'claude' })
  installProviderRelayRoute({
    current: async () => null,
    all: async () => [],
    appVersion: '0.0.0',
    idleStopMs: () => null
  })

  const check = (index: number, chat = index) => {
    const record: ProviderRelayRunRecord = {
      sessionId: `chat-${chat}`,
      provider: 'claude',
      location: { executionHostId: 'local' },
      lastRunPlacement: {
        fence: 1,
        kind: 'relayed',
        relayId: `relay-${chat}`,
        daemon: { instance: `${DAEMON_PREFIX}${index}`, pid: index + 1, startedAtMs: 1 },
        agent: {
          hostId: 'local',
          pid: chat + 1_001,
          processStartTimeMs: null,
          spawnToken: `t-${chat}`
        }
      }
    }
    return providerRelayRunLiveness(record, { observe: true })
  }
  return { check, daemonProbe }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it.skipIf(process.platform === 'win32')(
  'shares overlapping and fresh daemon proofs, then probes again at expiry after a clock rollback',
  async () => {
    const { check, daemonProbe } = await startLivenessChecks()
    expect(await Promise.all([check(0), check(0, 1)])).toEqual(['gone', 'gone'])
    expect(daemonProbe).toHaveBeenCalledTimes(1)

    vi.setSystemTime(1_000)
    vi.advanceTimersByTime(1_999)
    expect(await check(0)).toBe('gone')
    expect(daemonProbe).toHaveBeenCalledTimes(1)

    daemonProbe.mockResolvedValueOnce({ outcome: 'indeterminate', reason: 'probe unavailable' })
    vi.advanceTimersByTime(1)
    expect(await check(0)).toBe('unknown')
    expect(daemonProbe).toHaveBeenCalledTimes(2)
  }
)

it.skipIf(process.platform === 'win32').each([100, 1_000])(
  'visits at most twice as many expiry entries as %i distinct retired daemon starts',
  async (starts) => {
    const { check, daemonProbe } = await startLivenessChecks()
    let visits = 0
    const entries = Map.prototype[Symbol.iterator]
    vi.spyOn(Map.prototype, Symbol.iterator).mockImplementation(function (
      this: Map<unknown, unknown>
    ) {
      const iterator = entries.call(this)
      const next = iterator.next.bind(iterator)
      iterator.next = () => {
        const result = next()
        const key = result.value?.[0]
        if (typeof key === 'string' && key.startsWith(DAEMON_PREFIX)) {
          visits += 1
        }
        return result
      }
      return iterator
    })

    for (let index = 0; index < starts; index += 1) {
      await check(index)
    }
    vi.advanceTimersByTime(2_000)
    expect(await check(0)).toBe('gone')
    expect(daemonProbe).toHaveBeenCalledTimes(starts + 1)
    // One fresh entry per miss in the burst, then each expired entry once.
    expect(visits).toBeLessThanOrEqual(2 * starts)
  }
)
