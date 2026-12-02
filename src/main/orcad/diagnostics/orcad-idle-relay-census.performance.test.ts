import { describe, expect, it, vi } from 'vitest'
import type { ProviderRelayInfo } from '../../daemon/protocol/daemon-provider-relay-protocol'
import {
  closeFinishedRelays,
  listRelaysByStart,
  type RelayListClient,
  type RelayStartListing
} from '../daemon/orcad-finished-relays'
import { countLiveOrcadDaemonWork, type OrcadDaemonGenerationCensus } from './orcad-terminal-census'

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
    outputEnded: true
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
          () => 'none',
          () => false
        )
        expect(count).toBe(5)
      }
      // Untouched unconnected newer daemon also performs zero listings across 10x polls.
      const zeroGen: OrcadDaemonGenerationCensus[] = [
        { protocolVersion: 67, sessions: [], liveRelays: 0, runningRelays: 0 }
      ]
      for (let i = 0; i < polls; i++) {
        const count = await countLiveOrcadDaemonWork(
          async () => zeroGen,
          countOutstanding,
          () => 'unconnected',
          () => false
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
    expect(small.result).toEqual({ closed: 20, unproven: 0, skipped: false })
    expect(large.result).toEqual({ closed: 200, unproven: 0, skipped: false })
    expect(large.peakInFlight).toBeLessThanOrEqual(8)
  })
})
