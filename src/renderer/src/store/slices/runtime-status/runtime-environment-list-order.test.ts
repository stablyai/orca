import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import {
  refreshRuntimeEnvironmentCatalog,
  setRuntimeEnvironmentCatalogSource
} from '@/runtime/rpc/environment-revisions/runtime-environment-pairing-refresh'
import { createTestStore } from '../../testing/app-store-test-fixture'

type Gate<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: Error) => void
}

function gate<T>(): Gate<T> {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const ID = 'env-ordered'
function server(pairingRevision: number, extra?: Partial<PublicKnownRuntimeEnvironment>) {
  return {
    id: ID,
    name: 'Build Box',
    createdAt: 1,
    updatedAt: pairingRevision,
    lastUsedAt: null,
    pairingRevision,
    runtimeId: `runtime-${pairingRevision}`,
    endpoints: [
      { id: 'ws', kind: 'websocket' as const, label: 'WebSocket', endpoint: 'ws://192.0.2.90:6768' }
    ],
    preferredEndpointId: 'ws',
    ...extra
  } satisfies PublicKnownRuntimeEnvironment
}

const pendingLists: Gate<PublicKnownRuntimeEnvironment[]>[] = []

beforeEach(() => {
  pendingLists.length = 0
  vi.stubGlobal('window', {
    api: {
      runtimeEnvironments: {
        list: () => {
          const next = gate<PublicKnownRuntimeEnvironment[]>()
          pendingLists.push(next)
          return next.promise
        },
        getStatus: async () => createCompatibleRuntimeStatusResponse('runtime-1')
      },
      updater: { getVersion: async () => '1.3.0' }
    }
  })
})

afterEach(() => {
  setRuntimeEnvironmentCatalogSource(null)
  vi.unstubAllGlobals()
})

describe('request-ordered saved-server list publication', () => {
  it('drops an older list that resolves after a newer list has published', async () => {
    const store = createTestStore()
    const older = store.getState().listRuntimeEnvironments()
    const newer = store.getState().listRuntimeEnvironments()
    expect(pendingLists).toHaveLength(2)

    const newerRows = [server(2)]
    const olderRows = [server(1)]
    pendingLists[1].resolve(newerRows)
    store.getState().setRuntimeEnvironments(await newer)
    expect(store.getState().runtimeEnvironments.map((env) => env.pairingRevision)).toEqual([2])

    pendingLists[0].resolve(olderRows)
    store.getState().setRuntimeEnvironments(await older)
    expect(store.getState().runtimeEnvironments.map((env) => env.pairingRevision)).toEqual([2])
  })

  it('keeps a removal published by a newer writer when an older list resolves later', async () => {
    const store = createTestStore()
    store.getState().setRuntimeEnvironments([server(1)])
    setRuntimeEnvironmentCatalogSource({
      list: () => store.getState().listRuntimeEnvironments(),
      publish: (environments) => store.getState().setRuntimeEnvironments(environments)
    })

    // Writer A (e.g. Settings catalog or update refresh) requests a list before removal.
    const olderRead = store.getState().listRuntimeEnvironments()
    // Writer B (e.g. IPC catalog-changed / host removal) requests and publishes the removal.
    const removalRefresh = refreshRuntimeEnvironmentCatalog()
    expect(pendingLists).toHaveLength(2)

    pendingLists[1].resolve([])
    await removalRefresh
    expect(store.getState().runtimeEnvironments).toEqual([])
    expect(store.getState().removedRuntimeEnvironmentIds.has(ID)).toBe(true)

    // Writer A's pre-removal list arrives late and must not resurrect the removed server.
    pendingLists[0].resolve([server(1)])
    store.getState().setRuntimeEnvironments(await olderRead)
    expect(store.getState().runtimeEnvironments).toEqual([])
    expect(store.getState().removedRuntimeEnvironmentIds.has(ID)).toBe(true)
  })

  it('keeps a re-pair published by a newer writer when an older list resolves later', async () => {
    const store = createTestStore()
    store.getState().setRuntimeEnvironments([server(1)])
    setRuntimeEnvironmentCatalogSource({
      list: () => store.getState().listRuntimeEnvironments(),
      publish: (environments) => store.getState().setRuntimeEnvironments(environments)
    })

    // Older catalog refresh started before the re-pair.
    const olderCatalogRefresh = refreshRuntimeEnvironmentCatalog()
    // Newer writer (e.g. add-host / WSL / update refresh) lists after the re-pair.
    const newerRead = store.getState().listRuntimeEnvironments()
    expect(pendingLists).toHaveLength(2)

    pendingLists[1].resolve([server(2)])
    store.getState().setRuntimeEnvironments(await newerRead)
    expect(store.getState().runtimeEnvironments.map((env) => env.pairingRevision)).toEqual([2])

    pendingLists[0].resolve([server(1)])
    await olderCatalogRefresh
    expect(store.getState().runtimeEnvironments.map((env) => env.pairingRevision)).toEqual([2])
  })

  it('still admits a fresher list after metadata-only pairedDeviceId enrichment', async () => {
    const store = createTestStore()
    store.getState().setRuntimeEnvironments([server(1)])
    const beforeEnrichment = store.getState().runtimeEnvironments

    const inFlight = store.getState().listRuntimeEnvironments()
    expect(pendingLists).toHaveLength(1)

    // Status publication enriches pairedDeviceId in-place by cloning runtimeEnvironments.
    const { result } = createCompatibleRuntimeStatusResponse('runtime-1')
    store.getState().setRuntimeEnvironmentStatus(ID, {
      status: { ...result, pairedDeviceId: 'device-enriched' },
      checkedAt: 10
    })
    expect(store.getState().runtimeEnvironments).not.toBe(beforeEnrichment)
    expect(store.getState().runtimeEnvironments[0]?.pairedDeviceId).toBe('device-enriched')

    // The in-flight list predates only metadata enrichment, not a newer list; it must still publish.
    pendingLists[0].resolve([server(2)])
    store.getState().setRuntimeEnvironments(await inFlight)
    expect(store.getState().runtimeEnvironments.map((env) => env.pairingRevision)).toEqual([2])
  })

  it('lets an earlier list publish if a later-requested list fails without publishing', async () => {
    const store = createTestStore()
    const earlier = store.getState().listRuntimeEnvironments()
    const later = store.getState().listRuntimeEnvironments()
    expect(pendingLists).toHaveLength(2)

    pendingLists[1].reject(new Error('list failed'))
    await expect(later).rejects.toThrow('list failed')

    pendingLists[0].resolve([server(2)])
    store.getState().setRuntimeEnvironments(await earlier)
    expect(store.getState().runtimeEnvironments.map((env) => env.pairingRevision)).toEqual([2])
  })
})
