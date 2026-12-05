import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { KeyedDeadlines } from '../../shared/collections/keyed-deadlines'
import type { RuntimeHostStatusSnapshot } from '../../shared/remote-runtime/host-status/runtime-host-status'
import { trackRuntimeEnvironmentVerifiedTransitions } from '../ipc/runtime-environments/status/runtime-environment-verified-transitions'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { FederatedDispatchRow } from '../runtime/orchestration/db/orchestration-records'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { readCachedFederatedFleetSnapshots } from '../runtime/orchestration/legacy-remote-home/federated-fleet-observation-cache'
import { runtimeConversationWorkersHost } from './runtime-conversation-workers-host'

const transport = vi.hoisted(() =>
  vi.fn(async () => ({
    observations: new Map(),
    hosts: new Map(),
    homeAutoReleases: new Map(),
    errors: []
  }))
)
vi.mock('../runtime/orchestration/legacy-remote-home/federated-fleet-snapshot', () => ({
  FLEET_HOST_CONCURRENCY: 4,
  FLEET_HOST_TIMEOUT_MS: 3_000,
  readFederatedFleetSnapshots: transport
}))

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000)
  transport.mockClear()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it.each([100, 1_000])(
  'retains no verification records for %i retired paired hosts',
  async (count) => {
    const db = new OrchestrationDb(':memory:')
    const runtime = new OrcaRuntimeService(null)
    runtime.setOrchestrationDb(db)
    let status: ((snapshot: RuntimeHostStatusSnapshot) => void) | undefined
    vi.spyOn(runtime, 'onOrchestrationEnvironmentVerified').mockImplementation((listener) => {
      status = trackRuntimeEnvironmentVerifiedTransitions(listener)
      return () => {
        status = undefined
      }
    })
    const heaps = new Set<KeyedDeadlines>()
    const set = KeyedDeadlines.prototype.set
    vi.spyOn(KeyedDeadlines.prototype, 'set').mockImplementation(function (
      this: KeyedDeadlines,
      key,
      at
    ) {
      heaps.add(this)
      set.call(this, key, at)
    })
    const row: FederatedDispatchRow = {
      dispatch_id: 'warm',
      environment_id: 'warm-host',
      environment_name: 'Warm',
      peer_fingerprint: 'peer',
      remote_runtime_epoch: null,
      protocol_version: 1,
      remote_worktree_id: null,
      remote_terminal_handle: null,
      to_home_imported_sequence: 0,
      to_home_acknowledged_sequence: 0,
      home_auto_release_at: null,
      home_auto_release_state: null,
      created_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-01T00:00:00Z'
    }
    const maps: Map<unknown, unknown>[] = []
    const original = globalThis.Map
    class RecordedMap<K, V> extends original<K, V> {
      constructor(entries?: readonly (readonly [K, V])[] | null) {
        super(entries)
        maps.push(this)
      }
    }
    let stop: (() => void) | undefined
    try {
      vi.stubGlobal('Map', RecordedMap)
      const warm = readCachedFederatedFleetSnapshots({
        db,
        runtime,
        dispatchIds: ['warm'],
        federatedRows: [row],
        isOpen: () => true
      })
      vi.unstubAllGlobals()
      await warm
      await vi.advanceTimersByTimeAsync(0)
      const host = runtimeConversationWorkersHost(runtime)
      const wake = vi.fn()
      stop = host.subscribe?.(wake)
      const emitStatus = (environmentId: string, retired = false) =>
        status?.({
          environmentId,
          pairingRevision: 1,
          sequence: retired ? 2 : 1,
          checkedAt: 1_000,
          status: null,
          verification: 'verified',
          transport: 'ready',
          ...(retired ? { retired: true } : {})
        })
      const release = host.watchSurface?.('host:watched', () => {})
      emitStatus('watched')
      const markers = maps.find((map) => map.has('watched'))
      expect(markers?.size).toBe(1)
      expect(wake).toHaveBeenCalledExactlyOnceWith('host:watched')
      emitStatus('watched', true)
      release?.()

      for (let i = 0; i < count; i++) {
        const id = `retired-${i}`
        const releaseHost = host.watchSurface?.(`host:${id}`, () => {})
        emitStatus(id)
        emitStatus(id, true)
        releaseHost?.()
        emitStatus(`unwatched-${i}`)
        emitStatus(`unwatched-${i}`, true)
      }
      await vi.advanceTimersByTimeAsync(600_001)
      expect(markers?.size).toBe(0)
      expect([...heaps].map((heap) => heap.size)).toEqual([1])
      expect(transport).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      stop?.()
      db.close()
    }
  }
)
