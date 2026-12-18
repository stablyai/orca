import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import {
  buildRuntimeClientEventEnvironmentKey,
  createRuntimeEnvironmentStoreSyncSubscriber,
  getReachableRuntimeEnvironmentIds,
  getRuntimeClientEventEnvironmentIds,
  pickRuntimeEnvironmentSyncState
} from './runtime-environment-subscription-selection'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { setRuntimeEnvironmentCatalogSource } from '@/runtime/rpc/environment-revisions/runtime-environment-pairing-refresh'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { clearRuntimeEnvironmentConnectionGenerations } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { createCompatibleRuntimeStatusResponseIfNeeded } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import type { RuntimeHostStatusSnapshot } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'

const ENV_ID = 'paired-reload-env'
const ENV = publicRuntimeEnvironment({
  id: ENV_ID,
  name: 'Linux Server',
  pairingRevision: 100
})

let sequence = 1
function makeSnapshot(patch: Partial<RuntimeHostStatusSnapshot> = {}): RuntimeHostStatusSnapshot {
  return {
    environmentId: ENV_ID,
    pairingRevision: 100,
    sequence: sequence++,
    checkedAt: 1_700_000_000_000,
    transport: 'ready',
    verification: 'verified',
    status: {
      runtimeId: 'rt-1',
      rendererGraphEpoch: 1,
      graphStatus: 'ready',
      authoritativeWindowId: null,
      liveTabCount: 0,
      liveLeafCount: 0
    },
    ...patch
  }
}

beforeEach(() => {
  sequence = 1
  clearRuntimeCompatibilityCache(ENV_ID)
  clearRuntimeEnvironmentConnectionGenerations()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

afterEach(() => {
  setRuntimeEnvironmentCatalogSource(null)
  vi.unstubAllGlobals()
})

describe('paired server reload project refresh invariants (#47481)', () => {
  it('applies a pre-hydration live status snapshot once catalog hydration lists the host', async () => {
    setRuntimeEnvironmentCatalogSource({
      list: async () => [ENV],
      publish: (environments) => useAppStore.getState().setRuntimeEnvironments(environments)
    })

    useAppStore.getState().applyRuntimeHostStatusSnapshot(makeSnapshot())
    await vi.waitFor(() => {
      expect(
        useAppStore.getState().runtimeStatusByEnvironmentId.get(ENV_ID)?.status?.runtimeId
      ).toBe('rt-1')
    })
  })

  it('re-requests project refresh when connectionGeneration advances on a host already in contact', () => {
    useAppStore.getState().setRuntimeEnvironments([ENV])
    const refreshed: string[] = []
    let previous = pickRuntimeEnvironmentSyncState(useAppStore.getState(), readRuntimeStatuses())
    const handleWrite = createRuntimeEnvironmentStoreSyncSubscriber({
      initialDesiredEnvironmentIds: getRuntimeClientEventEnvironmentIds(previous),
      initialReachableEnvironmentIds: getReachableRuntimeEnvironmentIds(previous),
      buildEnvironmentKey: buildRuntimeClientEventEnvironmentKey,
      getDesiredEnvironmentIds: getRuntimeClientEventEnvironmentIds,
      getReachableEnvironmentIds: getReachableRuntimeEnvironmentIds,
      requestProjectRefresh: (id) => refreshed.push(id),
      markEnvironmentSshStateStale: () => {},
      sync: () => {}
    })
    const publish = (): void => {
      const next = pickRuntimeEnvironmentSyncState(useAppStore.getState(), readRuntimeStatuses())
      handleWrite(next, previous)
      previous = next
    }

    // Reloaded window observes transport ready before verification succeeds (runtime-unavailable), then verified status arrives.
    useAppStore
      .getState()
      .applyRuntimeHostStatusSnapshot(makeSnapshot({ verification: 'unavailable', status: null }))
    publish()
    expect(refreshed).toEqual([ENV_ID])

    // Verified status advances connectionGeneration (invalidating any in-flight catalog read from above).
    useAppStore.getState().applyRuntimeHostStatusSnapshot(makeSnapshot())
    publish()
    expect(refreshed).toEqual([ENV_ID, ENV_ID])

    // Server restarts on a new runtimeId while transport remains ready.
    useAppStore.getState().applyRuntimeHostStatusSnapshot(
      makeSnapshot({
        status: {
          runtimeId: 'rt-2',
          rendererGraphEpoch: 1,
          graphStatus: 'ready',
          authoritativeWindowId: null,
          liveTabCount: 0,
          liveLeafCount: 0
        }
      })
    )
    publish()
    expect(refreshed).toEqual([ENV_ID, ENV_ID, ENV_ID])
  })

  it('does not let a local-only fetchReposForAllHosts({ remoteHosts: skip }) drop an in-flight paired server catalog', async () => {
    useAppStore.getState().setRuntimeEnvironments([ENV])
    const remoteReposRequested = Promise.withResolvers<void>()
    const remoteRepoReady = Promise.withResolvers<unknown>()
    vi.stubGlobal('window', {
      api: {
        repos: {
          list: async () => []
        },
        runtimeEnvironments: {
          list: async () => [ENV],
          call: async (req: { method: string }) => {
            const compat = createCompatibleRuntimeStatusResponseIfNeeded(req)
            if (compat) {
              return compat
            }
            if (req.method === 'repo.list') {
              remoteReposRequested.resolve()
              return remoteRepoReady.promise
            }
            return {
              id: req.method,
              ok: false,
              error: { code: 'method_not_found', message: req.method }
            }
          }
        }
      }
    })

    const allHostLoad = useAppStore.getState().fetchReposForAllHosts()
    await remoteReposRequested.promise
    await useAppStore.getState().fetchReposForAllHosts({ remoteHosts: 'skip' })

    remoteRepoReady.resolve({
      id: 'repos.list',
      ok: true,
      result: {
        repos: [
          {
            id: 'remote-repo-1',
            path: '/srv/app',
            displayName: 'app',
            badgeColor: '#000',
            addedAt: 1,
            kind: 'git'
          }
        ]
      },
      _meta: { runtimeId: 'rt-1' }
    })
    await allHostLoad

    expect(useAppStore.getState().repos.map((r) => r.id)).toContain('remote-repo-1')
  })
})
