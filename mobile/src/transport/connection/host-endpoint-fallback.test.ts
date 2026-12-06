import { describe, expect, it, vi } from 'vitest'

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async () => null,
    setItem: async () => undefined
  }
}))

vi.mock('expo-network', () => ({
  NetworkStateType: { WIFI: 'WIFI', CELLULAR: 'CELLULAR' },
  getNetworkStateAsync: async () => ({ type: 'WIFI', isConnected: true }),
  getIpAddressAsync: async () => '192.168.1.5'
}))
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { HostEndpoint } from '../../host-catalog/host-endpoints'
import type { ScheduleTimer } from '../../platform/timer-scheduler'
import type { RpcClient } from '../rpc/rpc-client-contract'
import type { ConnectionState } from './connection-state'
import { HostEndpointFallback } from './host-endpoint-fallback'
import type { MobileConnectionPath, StableLogicalRpcClient } from './stable-logical-rpc-client'

const LAN: HostEndpoint = { address: 'ws://192.168.1.5:6768', kind: 'lan' }
const TAILNET: HostEndpoint = { address: 'ws://100.101.1.2:6768', kind: 'tailscale' }
const ENDPOINTS = [LAN, TAILNET]

function createFakeLogical(
  options: {
    state?: ConnectionState
    pendingPath?: MobileConnectionPath | null
  } = {}
) {
  let state = options.state ?? 'reconnecting'
  let activePath: MobileConnectionPath = 'lan'
  let pendingPath = options.pendingPath ?? null
  const listeners = new Set<(state: ConnectionState) => void>()
  const migrations: { client: RpcClient; path: MobileConnectionPath }[] = []
  const migrateTo = vi.fn(async (client: RpcClient, path: MobileConnectionPath) => {
    migrations.push({ client, path })
    activePath = path
    pendingPath = null
    setState('connected')
  })
  function setState(next: ConnectionState): void {
    state = next
    for (const listener of listeners) {
      listener(next)
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fallback only reads state/paths, subscribes to state, and migrates through these test stubs.
  const logical = {
    getState: () => state,
    getActivePath: () => activePath,
    getPendingPath: () => pendingPath,
    onStateChange: (listener: (state: ConnectionState) => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    migrateTo
  } as unknown as StableLogicalRpcClient
  return { logical, migrations, migrateTo, setState }
}

function createManualTimers() {
  let nextId = 0
  const pending = new Map<number, { handler: () => void; delayMs: number }>()
  const setTimer: ScheduleTimer = (handler, delayMs) => {
    const id = (nextId += 1)
    pending.set(id, { handler, delayMs })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these test timer handles are numeric map keys; the fallback only hands them back to clearTimer.
    return id as unknown as ReturnType<typeof setTimeout>
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test timer only needs the null check and numeric key lookup; the fallback never inspects a handle.
  const clearTimer = ((handle: ReturnType<typeof setTimeout> | null) => {
    if (handle !== null) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handle came from the numeric id counter above, not from setTimeout.
      pending.delete(handle as unknown as number)
    }
  }) as typeof clearTimeout
  return {
    setTimer,
    clearTimer,
    delays: () => [...pending.values()].map((timer) => timer.delayMs),
    runNext: () => {
      const entry = pending.entries().next()
      if (entry.done) {
        throw new Error('no timer scheduled')
      }
      pending.delete(entry.value[0])
      entry.value[1].handler()
    }
  }
}

function fallbackFor(
  fake: ReturnType<typeof createFakeLogical>,
  timers: ReturnType<typeof createManualTimers>,
  overrides: {
    endpoints?: readonly HostEndpoint[]
    activeEndpoint?: string
    openDirect?: (endpoint: string) => RpcClient
    lastGoodEndpoint?: () => Promise<string | null>
    recordGoodEndpoint?: () => Promise<void>
    onSelected?: (endpoint: string) => void
  } = {}
): HostEndpointFallback {
  return new HostEndpointFallback({
    logical: fake.logical,
    hostId: 'host-1',
    endpoints: overrides.endpoints ?? ENDPOINTS,
    activeEndpoint: overrides.activeEndpoint ?? LAN.address,
    hasRelay: false,
    openDirect: overrides.openDirect ?? (() => createFakeRpcClient()),
    isForeground: () => true,
    lastGoodEndpoint: overrides.lastGoodEndpoint ?? (async () => null),
    recordGoodEndpoint: overrides.recordGoodEndpoint ?? (async () => undefined),
    onSelected: overrides.onSelected,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer
  })
}

describe('host endpoint fallback', () => {
  it('leaves a single endpoint host to the existing dialer', () => {
    const fake = createFakeLogical()
    const timers = createManualTimers()
    const fallback = new HostEndpointFallback({
      logical: fake.logical,
      hostId: 'host-1',
      endpoints: [LAN],
      activeEndpoint: LAN.address,
      hasRelay: false,
      openDirect: () => createFakeRpcClient(),
      isForeground: () => true,
      recordGoodEndpoint: async () => undefined,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer
    })

    fallback.start()

    expect(timers.delays()).toEqual([])
  })

  it('waits for the first dial before probing, then uses the last good route', async () => {
    const fake = createFakeLogical()
    const timers = createManualTimers()
    const dialed: string[] = []
    const onSelected = vi.fn()
    const recordGoodEndpoint = vi.fn(async () => undefined)
    const fallback = fallbackFor(fake, timers, {
      lastGoodEndpoint: async () => TAILNET.address,
      recordGoodEndpoint,
      onSelected,
      openDirect: (endpoint) => {
        dialed.push(endpoint)
        return createFakeRpcClient()
      }
    })

    fallback.start()
    expect(timers.delays()).toEqual([1_500])

    timers.runNext()
    await vi.waitFor(() => expect(fake.migrations).toHaveLength(1))

    expect(dialed).toEqual([TAILNET.address])
    expect(fake.migrations[0]?.path).toBe('tailscale')
    expect(onSelected).toHaveBeenCalledWith(TAILNET.address)
    expect(recordGoodEndpoint).toHaveBeenCalledWith('host-1', TAILNET.address)
  })

  it('does not probe a connected host', () => {
    const fake = createFakeLogical({ state: 'connected' })
    const timers = createManualTimers()
    const openDirect = vi.fn(() => createFakeRpcClient({ getState: () => 'connecting' }))
    const fallback = fallbackFor(fake, timers, { openDirect })

    fallback.start()

    expect(timers.delays()).toEqual([])
    expect(openDirect).not.toHaveBeenCalled()
  })

  it('leaves relay recovery to the supervisor and backs off', () => {
    const fake = createFakeLogical({ pendingPath: 'relay' })
    const timers = createManualTimers()
    const openDirect = vi.fn(() => createFakeRpcClient())
    const fallback = fallbackFor(fake, timers, { openDirect })

    fallback.start()
    timers.runNext()

    expect(openDirect).not.toHaveBeenCalled()
    expect(timers.delays()).toEqual([4_000])
  })

  it('closes a candidate that connected only after the primary won the race', async () => {
    const fake = createFakeLogical()
    const timers = createManualTimers()
    const client = createFakeRpcClient()
    const close = vi.fn()
    client.close = close
    const fallback = fallbackFor(fake, timers, {
      openDirect: () => {
        fake.setState('connected')
        return client
      }
    })

    fallback.start()
    timers.runNext()
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce())

    expect(fake.migrateTo).not.toHaveBeenCalled()
  })

  it('cancels its timer in the background and probes at once on return', () => {
    const fake = createFakeLogical()
    const timers = createManualTimers()
    const fallback = fallbackFor(fake, timers)

    fallback.start()
    expect(timers.delays()).toEqual([1_500])

    fallback.setForeground(false)
    expect(timers.delays()).toEqual([])

    fallback.setForeground(true)
    expect(timers.delays()).toEqual([0])
  })

  it('rotates retries so a later slow route still gets its full probe', async () => {
    vi.useFakeTimers()
    try {
      const endpoints = Array.from({ length: 8 }, (_, index) => ({
        address: `ws://192.168.1.${30 + index}:6768`,
        kind: 'lan' as const
      }))
      const working = endpoints[7]!
      const dialed: string[] = []
      const fake = createFakeLogical()
      const timers = createManualTimers()
      const fallback = fallbackFor(fake, timers, {
        endpoints,
        activeEndpoint: endpoints[0]!.address,
        openDirect: (address) => {
          dialed.push(address)
          const client = createFakeRpcClient({ getState: () => 'connecting' })
          if (address === working.address) {
            setTimeout(() => client.pushState('connected'), 2_000)
          }
          return client
        }
      })

      fallback.start()
      timers.runNext()
      await vi.advanceTimersByTimeAsync(12_000)

      expect(fake.migrations).toHaveLength(0)
      expect(dialed).not.toContain(working.address)

      timers.runNext()
      await vi.advanceTimersByTimeAsync(12_000)

      expect(fake.migrations).toHaveLength(1)
      expect(dialed).toContain(working.address)
    } finally {
      vi.useRealTimers()
    }
  })

  it('restarts immediately when the network changes', () => {
    const fake = createFakeLogical()
    const timers = createManualTimers()
    const fallback = fallbackFor(fake, timers)

    fallback.start()
    fallback.nudge('network-change')

    expect(timers.delays()).toEqual([0])
  })
})
