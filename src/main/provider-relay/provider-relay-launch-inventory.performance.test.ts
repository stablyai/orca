import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import {
  MAX_TARGETED_CACHE_ENTRIES,
  TARGETED_LOOKUP_FRESH_MS,
  targetedLookupCacheSizes
} from './provider-relay-targeted-lookup'

const makeRelay = (
  relayId: string,
  overrides: Partial<ProviderRelayInfo> = {}
): ProviderRelayInfo => ({
  relayId,
  chatKey: `chat-${relayId}`,
  agent: 'antigravity',
  pid: 1234,
  spawnedAtMs: 1,
  attached: false,
  exit: null,
  nextSeq: 1,
  ackedSeq: 0,
  pendingCount: 0,
  ...overrides
})

afterEach(() => {
  vi.useRealTimers()
})

describe('provider-relay targeted lookup cache and cleanup bounds', () => {
  it('prunes expired entries in O(D) head-order visits at D=100 vs 10D=1,000 and caps memory at <= 1,024', async () => {
    const measureExpiryVisits = async (distinctRelays: number) => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(1_000_000)
      vi.resetModules()
      const { lookupTargetedProviderRelay, targetedLookupCacheSizes: sizes } =
        await import('./provider-relay-targeted-lookup')

      const fakeClient = {
        getDaemonIdentity: () => ({ providerRelay: true, launchNonce: 'inst-scale' }),
        onEvent: () => () => {},
        onDisconnected: () => () => {},
        request: async (_type: string, payload?: { relayIds?: string[] }) => {
          const id = payload?.relayIds?.[0] ?? 'r-0'
          return {
            daemonInstance: 'inst-scale',
            relays: [makeRelay(id, { exit: { code: 0, signal: null, idleStopped: true } })]
          }
        }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake implements only DaemonClient members used by targeted lookup
      const client = fakeClient as unknown as DaemonClient

      let mapStepCount = 0
      const origEntries = Map.prototype[Symbol.iterator]
      Map.prototype[Symbol.iterator] = function* (this: Map<unknown, unknown>) {
        for (const entry of origEntries.call(this)) {
          mapStepCount += 1
          yield entry
        }
        return undefined
      }

      try {
        for (let i = 0; i < distinctRelays; i += 1) {
          vi.setSystemTime(1_000_000 + i)
          await lookupTargetedProviderRelay(client, 'inst-scale', `r-${i}`, {
            fresh: false,
            observe: true,
            keep: async () => {}
          })
        }
        // Advance past TTL so one lookup prunes expired head cleanly.
        vi.setSystemTime(1_000_000 + distinctRelays + TARGETED_LOOKUP_FRESH_MS + 10)
        await lookupTargetedProviderRelay(client, 'inst-scale', 'r-after', {
          fresh: false,
          observe: true,
          keep: async () => {}
        })
      } finally {
        Map.prototype[Symbol.iterator] = origEntries
      }

      const finalSizes = sizes()
      return { mapStepCount, finalSizes }
    }

    const small = await measureExpiryVisits(100)
    const large = await measureExpiryVisits(1_000)
    // O(D) scaling: 10x distinct relays must stay well below quadratic (50x) visits.
    expect(large.mapStepCount).toBeLessThan(small.mapStepCount * 20)

    // Strict <= 1,024 cap on both settledLookups and idleStoppedRelays even at 1,500 distinct relays.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(2_000_000)
    vi.resetModules()
    const {
      lookupTargetedProviderRelay,
      targetedLookupCacheSizes: capSizes,
      MAX_TARGETED_CACHE_ENTRIES: cap
    } = await import('./provider-relay-targeted-lookup')
    const fakeClient = {
      getDaemonIdentity: () => ({ providerRelay: true, launchNonce: 'inst-cap' }),
      onEvent: () => () => {},
      onDisconnected: () => () => {},
      request: async (_type: string, payload?: { relayIds?: string[] }) => {
        const id = payload?.relayIds?.[0] ?? 'r-0'
        return {
          daemonInstance: 'inst-cap',
          relays: [makeRelay(id, { exit: { code: 0, signal: null, idleStopped: true } })]
        }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake implements only DaemonClient members used by targeted lookup
    const client = fakeClient as unknown as DaemonClient
    for (let i = 0; i < 1_500; i += 1) {
      await lookupTargetedProviderRelay(client, 'inst-cap', `cap-${i}`, {
        fresh: false,
        observe: true,
        keep: async () => {}
      })
    }
    const afterCap = capSizes()
    expect(cap).toBe(MAX_TARGETED_CACHE_ENTRIES)
    expect(afterCap.settled).toBeLessThanOrEqual(MAX_TARGETED_CACHE_ENTRIES)
    expect(afterCap.idleStopped).toBeLessThanOrEqual(MAX_TARGETED_CACHE_ENTRIES)
    expect(afterCap.inFlight).toBe(0)
    // Touch static import so linter sees it used cleanly.
    expect(targetedLookupCacheSizes().inFlight).toBeGreaterThanOrEqual(0)
  })

  it('sends exactly 1 channel.close() when a fresh targeted ask overlaps active full-instance cleanup', async () => {
    vi.resetModules()
    const { listProviderRelayInstance, listProviderRelayOne } =
      await import('./provider-relay-launch-inventory')

    let releaseClose!: () => void
    const closeGate = new Promise<void>((resolve) => {
      releaseClose = resolve
    })
    const closedRelayIds: string[] = []
    const unsupported = makeRelay('r-unsupported', { agent: 'newer-unsupported-agent' })

    const fakeClient = {
      getDaemonIdentity: () => ({ providerRelay: true, launchNonce: 'inst-cleanup' }),
      onEvent: () => () => {},
      onDisconnected: () => () => {},
      request: async (type: string, payload?: { relayId?: string }) => {
        if (type === 'relayList') {
          return { daemonInstance: 'inst-cleanup', relays: [unsupported] }
        }
        if (type === 'relayClose') {
          closedRelayIds.push(payload?.relayId ?? '')
          await closeGate
          return {}
        }
        return {}
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake implements only DaemonClient members used by inventory
    const client = fakeClient as unknown as DaemonClient

    // Start full-instance listing whose cleanup blocks in channel.close('r-unsupported').
    const fullPromise = listProviderRelayInstance(client, 'inst-cleanup', false, false)
    await vi.waitFor(() => expect(closedRelayIds).toEqual(['r-unsupported']))

    // Concurrent fresh targeted ask while full-instance cleanup is active must not emit a duplicate close.
    const freshTargeted = listProviderRelayOne(client, 'inst-cleanup', 'r-unsupported', true, false)
    releaseClose()
    await Promise.all([fullPromise, freshTargeted])

    expect(closedRelayIds).toEqual(['r-unsupported'])
  })

  it('sends exactly 1 channel.close() in reverse overlap when targeted starts before full-instance cleanup', async () => {
    vi.resetModules()
    const { listProviderRelayInstance, listProviderRelayOne } =
      await import('./provider-relay-launch-inventory')

    let releaseTargetedList!: () => void
    const targetedGate = new Promise<void>((resolve) => {
      releaseTargetedList = resolve
    })
    const closedRelayIds: string[] = []
    const unsupported = makeRelay('r-rev-unsupported', { agent: 'newer-unsupported-agent' })

    const fakeClient = {
      getDaemonIdentity: () => ({ providerRelay: true, launchNonce: 'inst-rev' }),
      onEvent: () => () => {},
      onDisconnected: () => () => {},
      request: async (type: string, payload?: { relayId?: string; relayIds?: string[] }) => {
        if (type === 'relayList') {
          if (payload?.relayIds) {
            await targetedGate
          }
          return { daemonInstance: 'inst-rev', relays: [unsupported] }
        }
        if (type === 'relayClose') {
          closedRelayIds.push(payload?.relayId ?? '')
          return {}
        }
        return {}
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake implements only DaemonClient members used by inventory
    const client = fakeClient as unknown as DaemonClient

    // Start targeted lookup first (blocked on its list reply), then run full-instance listing & cleanup to completion.
    const targetedPromise = listProviderRelayOne(
      client,
      'inst-rev',
      'r-rev-unsupported',
      true,
      false
    )
    await listProviderRelayInstance(client, 'inst-rev', false, false)
    expect(closedRelayIds).toEqual(['r-rev-unsupported'])

    // Now resolve targeted reply: recentlyClosedUnsupported suppresses any duplicate close.
    releaseTargetedList()
    await targetedPromise
    expect(closedRelayIds).toEqual(['r-rev-unsupported'])
  })

  it('batches 100 recovery lookups into 1 RPC and promotes unfiltered older-daemon responses', async () => {
    vi.resetModules()
    const {
      prefetchProviderRelayInstanceBatch,
      listProviderRelayOne,
      registerReattachableProviderRelayAgent
    } = await import('./provider-relay-launch-inventory')
    registerReattachableProviderRelayAgent('antigravity', { provider: 'antigravity' })

    const all = Array.from({ length: 100 }, (_, i) => makeRelay(`r-batch-${i}`))
    let listCalls = 0
    const filteredClient = {
      getDaemonIdentity: () => ({ providerRelay: true, launchNonce: 'inst-batch' }),
      onEvent: () => () => {},
      onDisconnected: () => () => {},
      request: async (type: string, payload?: { relayIds?: string[] }) => {
        if (type !== 'relayList') {
          return {}
        }
        listCalls += 1
        const wanted = new Set(payload?.relayIds ?? [])
        return {
          daemonInstance: 'inst-batch',
          relays: all.filter((r) => wanted.has(r.relayId))
        }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake implements only DaemonClient members used by inventory
    const client = filteredClient as unknown as DaemonClient
    const ids = all.map((r) => r.relayId)
    await prefetchProviderRelayInstanceBatch(client, 'inst-batch', ids, false)
    for (const id of ids) {
      const res = await listProviderRelayOne(client, 'inst-batch', id, false, false)
      expect(res.answered).toBe(true)
      expect(res.info?.relayId).toBe(id)
    }
    expect(listCalls).toBe(1)

    // Unfiltered older daemon: first targeted lookup promotes full inventory so subsequent lookups issue 0 extra RPCs.
    let legacyCalls = 0
    const legacyClient = {
      getDaemonIdentity: () => ({ providerRelay: true, launchNonce: 'inst-legacy' }),
      onEvent: () => () => {},
      onDisconnected: () => () => {},
      request: async () => {
        legacyCalls += 1
        return { daemonInstance: 'inst-legacy', relays: all }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake implements only DaemonClient members used by inventory
    const legacy = legacyClient as unknown as DaemonClient
    await listProviderRelayOne(legacy, 'inst-legacy', 'r-batch-0', false, true)
    for (let i = 1; i < 20; i += 1) {
      const res = await listProviderRelayOne(legacy, 'inst-legacy', `r-batch-${i}`, false, true)
      expect(res.info?.relayId).toBe(`r-batch-${i}`)
    }
    expect(legacyCalls).toBe(1)
  })
})
