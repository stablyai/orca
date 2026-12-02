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
})
