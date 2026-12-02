import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProviderRelayInfo } from '../../daemon/protocol/daemon-provider-relay-protocol'
import * as newerHold from '../../daemon/providers/routing/daemon-newer-protocol-hold'
import {
  newerDaemonRelayClientInstance,
  newerDaemonRelayClients
} from '../../daemon/providers/routing/daemon-newer-protocol-relay-clients'
import {
  closeFinishedRelays,
  listRelaysByStart,
  type RelayListClient,
  type RelayStartListing
} from '../daemon/orcad-finished-relays'
import { countLiveOrcadDaemonWork, type OrcadDaemonGenerationCensus } from './orcad-terminal-census'

afterEach(() => {
  vi.restoreAllMocks()
  vi.spyOn(newerHold, 'heldNewerDaemonGenerations').mockReturnValue({
    runtimeDir: null,
    protocols: [],
    instances: new Map()
  })
  newerDaemonRelayClients()
  vi.restoreAllMocks()
})

function finishedRelay(index: number): ProviderRelayInfo {
  return {
    relayId: `r-${index}`,
    chatKey: `chat-${index}`,
    agent: 'codex',
    pid: 1000 + index,
    spawnedAtMs: 100,
    attached: false,
    exit: { code: 0, signal: null },
    nextSeq: 2,
    ackedSeq: 1,
    pendingCount: 0,
    outputEnded: true,
    exitDelivered: true
  }
}

describe('orcad idle relay census performance contract', () => {
  it('keeps steady-state live/running and untouched-newer polls at zero relay listings across 10x scale', async () => {
    const countOutstanding = vi.fn(async () => 0)
    const runPolls = async (polls: number) => {
      const generations: OrcadDaemonGenerationCensus[] = [
        { protocolVersion: 67, sessions: [], liveRelays: 5, runningRelays: 2 }
      ]
      for (let i = 0; i < polls; i++) {
        const count = await countLiveOrcadDaemonWork(
          async () => generations,
          countOutstanding,
          () => false
        )
        expect(count).toBe(5)
      }
      // Held newer daemon performs zero recurring idle listings across 10x polls.
      const zeroGen: OrcadDaemonGenerationCensus[] = [
        { protocolVersion: 67, sessions: [], liveRelays: 0, runningRelays: 0 }
      ]
      for (let i = 0; i < polls; i++) {
        const count = await countLiveOrcadDaemonWork(
          async () => zeroGen,
          countOutstanding,
          () => true
        )
        expect(count).toBeNull()
      }
    }

    await runPolls(10)
    await runPolls(100)
    expect(countOutstanding).not.toHaveBeenCalled()
  })

  it('coalesces overlapping relay listings and caps concurrent list fan-out', async () => {
    let listCalls = 0
    let inFlight = 0
    let peakInFlight = 0
    const clients: RelayListClient[] = Array.from({ length: 12 }, (_, index) => ({
      protocolVersion: 60 + index,
      isConnected: () => true,
      getDaemonIdentity: () => ({
        pid: 1000 + index,
        protocolVersion: 60 + index,
        launchNonce: `start-${index}`,
        startedAtMs: 1_000,
        providerRelay: true
      }),
      ensureConnectedWithin: async () => {},
      list: async () => {
        listCalls++
        inFlight++
        peakInFlight = Math.max(peakInFlight, inFlight)
        await Promise.resolve()
        inFlight--
        return {
          daemonInstance: `start-${index}`,
          reportsOutputEnded: true,
          relays: []
        }
      },
      close: async () => ({ closed: true }),
      newer: false
    }))

    // 5 overlapping census calls against 12 generations coalesce to 12 total listings, max 8 in flight.
    const results = await Promise.all(
      Array.from({ length: 5 }, () => listRelaysByStart({ getClients: async () => clients }))
    )
    expect(results.every((entry) => entry?.length === 12)).toBe(true)
    expect(listCalls).toBe(12)
    expect(peakInFlight).toBeLessThanOrEqual(8)
  })

  it('bounds finished-relay reclaim work linearly with rows and caps close concurrency', async () => {
    const measure = async (rows: number) => {
      let inFlight = 0
      let peakInFlight = 0
      let listCalls = 0
      let closeCalls = 0
      const start: RelayStartListing = {
        protocolVersion: 67,
        daemonInstance: 'start-67',
        sameStart: true,
        reportsOutputEnded: true,
        newer: false,
        relays: Array.from({ length: rows }, (_, i) => finishedRelay(i)),
        close: async () => {
          closeCalls++
          inFlight++
          peakInFlight = Math.max(peakInFlight, inFlight)
          await Promise.resolve()
          inFlight--
          return { closed: true }
        }
      }
      const result = await closeFinishedRelays([], async () => {
        listCalls++
        return [start]
      })
      return { result, listCalls, closeCalls, peakInFlight }
    }

    const small = await measure(20)
    const large = await measure(200)

    expect(small.listCalls).toBe(1)
    expect(large.listCalls).toBe(1)
    expect(small.closeCalls).toBe(20)
    expect(large.closeCalls).toBe(200)
    expect(small.result).toMatchObject({ closed: 20, unproven: 0, skipped: false })
    expect(large.result).toMatchObject({ closed: 200, unproven: 0, skipped: false })
    expect(large.peakInFlight).toBeLessThanOrEqual(8)
  })

  it('answers repeated idle polls over 100 and 1,000 unchanged unread/ended relays with zero relayList RPCs', async () => {
    const countOutstanding = vi.fn(async () => 0)
    for (const relayCount of [100, 1_000]) {
      const unreadGen: OrcadDaemonGenerationCensus[] = [
        {
          protocolVersion: 67,
          providerRelay: true,
          sessions: [],
          liveRelays: relayCount,
          runningRelays: 0,
          outstandingRelays: relayCount
        }
      ]
      const finishedGen: OrcadDaemonGenerationCensus[] = [
        {
          protocolVersion: 67,
          providerRelay: true,
          sessions: [],
          liveRelays: relayCount,
          runningRelays: 0,
          outstandingRelays: 0
        }
      ]
      for (let poll = 0; poll < 10; poll++) {
        expect(
          await countLiveOrcadDaemonWork(
            async () => unreadGen,
            countOutstanding,
            () => false
          )
        ).toBe(relayCount)
        expect(
          await countLiveOrcadDaemonWork(
            async () => finishedGen,
            countOutstanding,
            () => false
          )
        ).toBe(0)
      }
    }
    expect(countOutstanding).not.toHaveBeenCalled()
  })

  it('keeps held-generation maintenance strictly O(H) across 10 vs 100 held generations', () => {
    const measureReads = (heldCount: number): number => {
      const raw = Array.from({ length: heldCount }, (_, i) => 100 + i)
      const instances = new Map(raw.map((v) => [v, `inst-${v}`]))
      let reads = 0
      const tracked = new Proxy(raw, {
        get(target, prop, receiver) {
          if (typeof prop === 'string' && /^\d+$/.test(prop)) {
            reads++
          }
          return Reflect.get(target, prop, receiver)
        }
      })
      vi.spyOn(newerHold, 'heldNewerDaemonGenerations').mockReturnValue({
        runtimeDir: '/tmp/orca-perf-held',
        protocols: tracked,
        instances
      })
      // Cold populate, then reset counter to measure warm maintenance (retaining all H entries).
      const clients = newerDaemonRelayClients()
      expect(clients).toHaveLength(heldCount)
      expect(newerDaemonRelayClientInstance(clients[heldCount - 1])).toBe(
        `inst-${100 + heldCount - 1}`
      )
      reads = 0
      const warmClients = newerDaemonRelayClients()
      expect(warmClients).toHaveLength(heldCount)
      // Clean up between scales.
      vi.spyOn(newerHold, 'heldNewerDaemonGenerations').mockReturnValue({
        runtimeDir: null,
        protocols: [],
        instances: new Map()
      })
      newerDaemonRelayClients()
      return reads
    }

    const reads10 = measureReads(10)
    const reads100 = measureReads(100)
    // Strictly linear O(H): 100 held generations does ~10x the element reads of 10, never ~100x.
    expect(reads10).toBe(20)
    expect(reads100).toBe(200)
  })

  it('starts zero post-abort relayList RPCs when all waiters abort during cold connect, while preserving surviving waiters', async () => {
    let listCalls = 0
    const releaseConnects: (() => void)[] = []
    const makeColdClient = (index: number): RelayListClient => {
      let connected = false
      return {
        protocolVersion: 70 + index,
        isConnected: () => connected,
        getDaemonIdentity: () =>
          connected
            ? {
                pid: 2000 + index,
                protocolVersion: 70 + index,
                launchNonce: `cold-${index}`,
                startedAtMs: 1_000,
                providerRelay: true
              }
            : null,
        ensureConnectedWithin: () =>
          new Promise<void>((resolve) => {
            releaseConnects.push(() => {
              connected = true
              resolve()
            })
          }),
        list: async () => {
          listCalls++
          return { daemonInstance: `cold-${index}`, reportsOutputEnded: true, relays: [] }
        },
        close: async () => ({ closed: true }),
        newer: false
      }
    }

    const clients = Array.from({ length: 12 }, (_, i) => makeColdClient(i))
    const abortController = new AbortController()
    const abortedCall = listRelaysByStart({
      getClients: async () => clients,
      signal: abortController.signal
    })
    // Wait a microtask so the first 8 cold connects are admitted.
    await Promise.resolve()
    await Promise.resolve()
    expect(releaseConnects).toHaveLength(8)
    abortController.abort()
    for (const finishConnect of releaseConnects.splice(0)) {
      finishConnect()
    }
    expect(await abortedCall).toBeNull()
    expect(listCalls).toBe(0)

    // When two callers share a cold connect and only one aborts, the surviving caller still succeeds.
    const sharedClient = makeColdClient(99)
    const ac1 = new AbortController()
    const p1 = listRelaysByStart({ getClients: async () => [sharedClient], signal: ac1.signal })
    const p2 = listRelaysByStart({ getClients: async () => [sharedClient] })
    await Promise.resolve()
    await Promise.resolve()
    ac1.abort()
    for (const finishConnect of releaseConnects.splice(0)) {
      finishConnect()
    }
    expect(await p1).toBeNull()
    const surviving = await p2
    expect(surviving).toHaveLength(1)
    expect(listCalls).toBe(1)
  })
})
