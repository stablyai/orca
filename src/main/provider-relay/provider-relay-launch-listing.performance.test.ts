// Perf contract: a launch's burst of kept-chat reattaches lists each daemon start once (from the
// launch pass), not once per chat, and a chat's check reads its own relay alone while overlapping
// checks share one named listing, so N kept chats cost O(N) relay rows rather than O(N^2).
import { expect, it, vi } from 'vitest'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'
import { mapWithConcurrency } from '../../shared/concurrency/map-with-concurrency'

const INSTANCE = 'daemon-start'

const relay = (index: number): ProviderRelayInfo => ({
  relayId: `relay-${index}`,
  chatKey: `chat-${index}`,
  agent: 'claude',
  pid: 1_000 + index,
  spawnedAtMs: 1,
  attached: true,
  exit: null,
  nextSeq: 1,
  ackedSeq: 0,
  pendingCount: 0
})

const record = (index: number) => ({
  sessionId: `chat-${index}`,
  provider: 'claude',
  location: { executionHostId: 'local' },
  lastRunPlacement: {
    fence: 1,
    kind: 'relayed',
    relayId: `relay-${index}`,
    daemon: { instance: INSTANCE, pid: 1, startedAtMs: 1 },
    agent: {
      hostId: 'host',
      pid: 1_000 + index,
      processStartTimeMs: null,
      spawnToken: `t-${index}`
    }
  }
})

function daemon(relays: ProviderRelayInfo[], filters = true) {
  let lists = 0
  let rows = 0
  const client = {
    getDaemonIdentity: () => ({
      providerRelay: true,
      pid: 1,
      startedAtMs: 1,
      launchNonce: INSTANCE
    }),
    isConnected: () => true,
    connectedListeners: new Set<() => void>(),
    ensureConnectedWithin: async () => {},
    onEvent: () => () => {},
    onDisconnected: () => () => {},
    request: (type: string, payload?: { relayIds?: string[] }) => {
      if (type === 'relayList') {
        // The daemon's filter: named relays alone (a daemon from before it answers with all).
        const named = filters && payload?.relayIds ? new Set(payload.relayIds) : null
        const answer = named ? relays.filter((one) => named.has(one.relayId)) : relays
        lists += 1
        rows += answer.length
        return Promise.resolve({ relays: answer, daemonInstance: INSTANCE })
      }
      return Promise.resolve({})
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: listing and liveness read only these members.
  const daemonClient = client as unknown as DaemonClient
  return { client: daemonClient, counts: () => ({ lists, rows }) }
}

it.skipIf(process.platform === 'win32')(
  'reattaches N and 10N kept chats with one listing of their daemon start',
  async () => {
    // 2,500 crosses one named listing's 1,024-relay limit.
    for (const chats of [100, 1_000, 2_500]) {
      vi.resetModules()
      const route = await import('./provider-relay-route')
      const inventory = await import('./provider-relay-launch-inventory')
      const liveness = await import('./provider-relay-run-liveness')
      const rebind = await import('./provider-relay-kept-rebind')
      const listing = await import('./provider-relay-launch-listing')
      inventory.registerReattachableProviderRelayAgent('claude', { provider: 'claude' })
      const relays = Array.from({ length: chats }, (_, index) => relay(index))
      const { client, counts } = daemon(relays)
      route.installProviderRelayRoute({
        current: async () => client,
        all: async () => [client],
        appVersion: '0.0.0',
        idleStopMs: () => null
      })
      await inventory.listKeptProviderRelays(async () => [client])
      const batched = (n: number) => 1 + Math.ceil((n - 1) / 1_024)
      // The launch's held-chat pass reads the launch listing, however many chats were saved: ten
      // times as many saved runs as live agents ask the daemon nothing more.
      const launch = counts()
      const saved = await Promise.all(
        Array.from({ length: chats * 10 }, (_, index) =>
          liveness.providerRelayRunLiveness(record(index), { atLaunch: true })
        )
      )
      expect(saved.filter((verdict) => verdict === 'kept')).toHaveLength(chats)
      expect(counts()).toEqual(launch)
      const held = counts()
      // The startup batch asks fresh, four at a time, as the launch continuation does.
      const verdicts = await mapWithConcurrency(relays, 4, (_, index) =>
        rebind.withProviderRelayRebind(`chat-${index}`, () =>
          liveness.providerRelayRunLiveness(record(index), { fresh: true })
        )
      )
      expect(verdicts.every((verdict) => verdict === 'kept')).toBe(true)
      expect(counts()).toEqual(held)
      // A failed attach still asks its daemon start again, about its own relay; that one-row answer
      // never stands in for the start's inventory, so the other chats still read as kept.
      listing.spendProviderRelayLaunchListing('chat-0')
      await rebind.withProviderRelayRebind('chat-0', () =>
        liveness.providerRelayRunLiveness(record(0), { fresh: true })
      )
      expect(counts()).toEqual({ lists: held.lists + 1, rows: held.rows + 1 })
      expect(
        await rebind.withProviderRelayRebind('chat-1', () =>
          liveness.providerRelayRunLiveness(record(1), { fresh: true })
        )
      ).toBe('kept')
      expect(counts().lists).toBe(held.lists + 1)
      // A startup slower than the launch listing's window renews it once, not once per chat.
      vi.useFakeTimers({ now: Date.now() + 6 * 60_000, toFake: ['Date'] })
      try {
        await mapWithConcurrency(relays.slice(1), 4, (_, index) =>
          rebind.withProviderRelayRebind(`chat-${index + 1}`, () =>
            liveness.providerRelayRunLiveness(record(index + 1), { fresh: true })
          )
        )
      } finally {
        vi.useRealTimers()
      }
      expect(counts().lists).toBeLessThanOrEqual(held.lists + 1 + 4)
      // Outside startup, each chat's own check (a send, an open) reads one row, not all of them.
      const before = counts()
      for (let index = 0; index < 20; index += 1) {
        expect(await liveness.providerRelayRunLiveness(record(index), { fresh: true })).toBe('kept')
      }
      expect(counts().rows - before.rows).toBe(20)
      // Two overlapping checks read two rows, and a burst of every chat at once reads each row once.
      const pair = counts()
      await Promise.all(
        [0, 1].map((index) => liveness.providerRelayRunLiveness(record(index), { fresh: true }))
      )
      expect(counts().rows - pair.rows).toBe(2)
      const burst = counts()
      await Promise.all(
        relays.map((_, index) => liveness.providerRelayRunLiveness(record(index), { fresh: true }))
      )
      expect(counts().lists - burst.lists).toBeLessThanOrEqual(batched(chats))
      expect(counts().rows - burst.rows).toBe(chats)
      // Ordinary opens, past the 2 s reuse window apart, read one row each.
      const opens = counts()
      for (let open = 1; open <= 3; open += 1) {
        vi.useFakeTimers({ now: Date.now() + open * 3_000, toFake: ['Date'] })
        try {
          expect(await liveness.providerRelayRunLiveness(record(open))).toBe('kept')
        } finally {
          vi.useRealTimers()
        }
      }
      expect(counts().rows - opens.rows).toBe(3)
    }
  }
)

it.skipIf(process.platform === 'win32')(
  'shares full listings with a daemon from before the relay filter',
  async () => {
    for (const chats of [100, 1_000]) {
      vi.resetModules()
      const route = await import('./provider-relay-route')
      const liveness = await import('./provider-relay-run-liveness')
      const inventory = await import('./provider-relay-launch-inventory')
      inventory.registerReattachableProviderRelayAgent('claude', { provider: 'claude' })
      const relays = Array.from({ length: chats }, (_, index) => relay(index))
      const { client, counts } = daemon(relays, false)
      route.installProviderRelayRoute({
        current: async () => client,
        all: async () => [client],
        appVersion: '0.0.0',
        idleStopMs: () => null
      })
      for (let round = 0; round < 3; round += 1) {
        await Promise.all(
          relays.map((_, index) =>
            liveness.providerRelayRunLiveness(record(index), { fresh: true })
          )
        )
      }
      // The first answer shows the daemon ignores names; every later burst shares one listing.
      expect(counts().lists).toBeLessThanOrEqual(2 + 2)
    }
  }
)
