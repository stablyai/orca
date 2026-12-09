// Perf contract: targeted relay liveness checks return 1 row per check at 100 and 1,000 relays
// on current daemons, and coalesce to 1 shared full listing (O(N), not O(N^2)) on older daemons.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import { DaemonClientListeners } from '../daemon/transport/client/daemon-client-listener-registry'
import { PROTOCOL_VERSION } from '../daemon/protocol/daemon-protocol-version'
import type {
  ProviderRelayInfo,
  ProviderRelayListResult
} from '../daemon/protocol/daemon-provider-relay-protocol'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'

const AGENT = 'codex-perf-test'
const PROVIDER = 'codex'

function makeRelay(index: number): ProviderRelayInfo {
  return {
    relayId: `r-${index}`,
    chatKey: `chat-${index}`,
    agent: AGENT,
    pid: process.pid,
    spawnedAtMs: 1,
    attached: false,
    exit: null,
    nextSeq: 5,
    ackedSeq: 5,
    pendingCount: 0
  }
}

function makeRecord(instance: string, index: number) {
  return {
    sessionId: `chat-${index}`,
    provider: PROVIDER,
    location: { executionHostId: LOCAL_EXECUTION_HOST_ID },
    lastRunPlacement: {
      fence: 1,
      kind: 'relayed' as const,
      daemon: { instance, pid: process.pid, startedAtMs: 1 },
      relayId: `r-${index}`,
      agent: {
        hostId: LOCAL_EXECUTION_HOST_ID,
        pid: process.pid,
        processStartTimeMs: 1,
        spawnToken: `tok-${index}`
      }
    }
  }
}

function makeScaledDaemon(instance: string, count: number, supportsRelayIds: boolean) {
  const relays = Array.from({ length: count }, (_, i) => makeRelay(i))
  const byId = new Map(relays.map((info) => [info.relayId, info]))
  let rpcCount = 0
  let rowsReturned = 0
  const payloads: unknown[] = []

  const raw = {
    protocolVersion: PROTOCOL_VERSION,
    isConnected: () => true,
    ensureConnectedWithin: async () => {},
    getDaemonIdentity: () => ({
      providerRelay: true as const,
      providerRelayKeep: true as const,
      pid: process.pid,
      startedAtMs: 1,
      launchNonce: instance
    }),
    onEvent: () => () => {},
    onConnectionClosed: () => () => {},
    connectedListeners: new DaemonClientListeners<() => void>(),
    request: async (
      type: string,
      payload?: { relayIds?: string[] }
    ): Promise<ProviderRelayListResult | Record<string, never>> => {
      if (type !== 'relayList') {
        return {}
      }
      rpcCount += 1
      payloads.push(payload)
      // Yield once so concurrent callers overlap as they do across a real socket round trip.
      await new Promise((resolve) => setImmediate(resolve))
      const resultRelays =
        supportsRelayIds && Array.isArray(payload?.relayIds)
          ? payload.relayIds.map((id) => byId.get(id)).filter((r): r is ProviderRelayInfo => !!r)
          : relays
      rowsReturned += resultRelays.length
      return supportsRelayIds
        ? {
            daemonInstance: instance,
            relays: resultRelays,
            listsChats: true,
            closesFinishedRelays: true
          }
        : { daemonInstance: instance, relays: resultRelays }
    },
    disconnect: () => {}
  }

  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: complete DaemonClient test stub for scale contract.
    client: raw as unknown as DaemonClient,
    stats: () => ({ rpcCount, rowsReturned, payloads: [...payloads] }),
    resetStats: () => {
      rpcCount = 0
      rowsReturned = 0
      payloads.length = 0
    }
  }
}

async function setupRoute(client: DaemonClient) {
  vi.resetModules()
  const relays = await import('./app-provider-relays')
  relays.registerReattachableProviderRelayAgent(AGENT, { provider: PROVIDER })
  relays.installProviderRelayRoute({
    current: async () => client,
    all: async () => [client],
    appVersion: '1.4.290',
    idleStopMs: () => null
  })
  return relays
}

describe('providerRelayRunLiveness scale contract (100 and 1,000 relays)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('current daemon returns 1 row per liveness check at 100 and 1,000 relays', async () => {
    for (const count of [100, 1_000]) {
      const instance = `current-${count}`
      const daemon = makeScaledDaemon(instance, count, true)
      const relays = await setupRoute(daemon.client)

      // Single check returns 1 row, not N rows.
      expect(await relays.providerRelayRunLiveness(makeRecord(instance, 0), { fresh: true })).toBe(
        'kept'
      )
      expect(daemon.stats()).toEqual({
        rpcCount: 1,
        rowsReturned: 1,
        payloads: [{ relayIds: ['r-0'] }]
      })

      // N concurrent checks return 1 row per check (N rows total, O(N), not O(N^2)).
      daemon.resetStats()
      const verdicts = await Promise.all(
        Array.from({ length: count }, (_, i) =>
          relays.providerRelayRunLiveness(makeRecord(instance, i), { observe: true })
        )
      )
      expect(verdicts.every((v) => v === 'kept')).toBe(true)
      const { rpcCount, rowsReturned } = daemon.stats()
      expect(rpcCount).toBe(count)
      expect(rowsReturned).toBe(count)
    }
  })

  it('older daemon coalesces N concurrent checks into 1 shared full listing at 100 and 1,000 relays', async () => {
    for (const count of [100, 1_000]) {
      let now = 20_000
      vi.spyOn(Date, 'now').mockImplementation(() => now)
      const instance = `legacy-${count}`
      const daemon = makeScaledDaemon(instance, count, false)
      const relays = await setupRoute(daemon.client)

      // Cold start: N concurrent checks share 1 listing (N rows total, not N^2).
      const cold = await Promise.all(
        Array.from({ length: count }, (_, i) =>
          relays.providerRelayRunLiveness(makeRecord(instance, i), { observe: true })
        )
      )
      expect(cold.every((v) => v === 'kept')).toBe(true)
      expect(daemon.stats().rpcCount).toBe(1)
      expect(daemon.stats().rowsReturned).toBe(count)

      // After 2 s cache window: N concurrent checks coalesce onto 1 full listing directly.
      daemon.resetStats()
      now += 2_500
      const warm = await Promise.all(
        Array.from({ length: count }, (_, i) =>
          relays.providerRelayRunLiveness(makeRecord(instance, i), { observe: true })
        )
      )
      expect(warm.every((v) => v === 'kept')).toBe(true)
      expect(daemon.stats()).toEqual({
        rpcCount: 1,
        rowsReturned: count,
        payloads: [undefined]
      })
    }
  })

  it('0-relay older daemon does not serialize N concurrent checks into N RPCs at 100 and 1,000 chats', async () => {
    for (const count of [100, 1_000]) {
      const instance = `legacy-empty-${count}`
      const daemon = makeScaledDaemon(instance, 0, false)
      const relays = await setupRoute(daemon.client)

      const verdicts = await Promise.all(
        Array.from({ length: count }, (_, i) =>
          relays.providerRelayRunLiveness(makeRecord(instance, i), { observe: true })
        )
      )
      expect(verdicts.every((v) => v === 'gone')).toBe(true)
      // 1 probe (marks unsupported without adopting empty list) + 1 coalesced full listing shared by the rest.
      expect(daemon.stats().rpcCount).toBe(2)
      expect(daemon.stats().rowsReturned).toBe(0)
    }
  })
})
