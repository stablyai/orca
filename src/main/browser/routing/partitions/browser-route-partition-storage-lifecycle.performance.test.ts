/**
 * Perf contract guarding STA-21019 (#53961):
 * - Retiring a batch of partitions must perform one batched durable `bindings.remove` call instead
 *   of N per-partition load + fsync/rename rewrites.
 * - Preparing a route page when nothing is retiring must add zero binding-store reads for the
 *   retirement gate, and checking an adopted retiring partition must take one `listBindings` read.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  deriveBrowserRoutePartition,
  deriveBrowserRoutePartitionStorageScope
} from './browser-route-identity'
import { BrowserRoutePartitionBindingStore } from './browser-route-partition-binding-store'
import {
  releaseBrowserRoutePartitionStorage,
  type BrowserRoutePartitionStorageDependencies
} from './browser-route-partition-storage-lifecycle'
import { resolveBrowserRouteSessionPartitionAfterRetirement } from '../sessions/browser-route-session-partition-binding'
import type { BrowserRouteElectronSession } from '../sessions/browser-route-session-policy'

function deferred<T = void>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

const IDENTITY = {
  orcaProfileId: 'orca-profile-1',
  browserProfileId: 'default',
  authorityConnectionIdentity: 'conn-1',
  executionHostIdentity: 'host-1'
}
const STORAGE_SCOPE = deriveBrowserRoutePartitionStorageScope({
  orcaProfileId: 'orca-profile-1',
  environmentId: 'env-1'
})
const PROXY = { host: '127.0.0.1' as const, port: 41001 }

describe('route partition lifecycle binding-store I/O perf contract', () => {
  let dir: string
  let bindingStore: BrowserRoutePartitionBindingStore

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-route-retirement-perf-'))
    bindingStore = new BrowserRoutePartitionBindingStore({
      filePath: join(dir, 'bindings.json'),
      isPartitionRetained: () => false
    })
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('batches bindings.remove to a single durable rewrite across N retired partitions', async () => {
    const partitions: string[] = []
    for (let i = 0; i < 5; i++) {
      const derived = deriveBrowserRoutePartition({ ...IDENTITY, browserProfileId: `profile-${i}` })
      bindingStore.set(derived.partition, derived.bindingFingerprint, STORAGE_SCOPE)
      partitions.push(derived.partition)
    }

    const removeSpy = vi.spyOn(bindingStore, 'remove')
    const deps: BrowserRoutePartitionStorageDependencies = {
      bindings: bindingStore,
      partitionDataRoot: join(dir, 'partitions'),
      isPartitionLive: () => false,
      clearPartitionStorage: async () => {},
      removePartitionDirectory: async () => {}
    }

    const result = await releaseBrowserRoutePartitionStorage(deps, partitions)

    expect(removeSpy).toHaveBeenCalledTimes(1)
    expect(result.removedBindings).toBe(5)
    expect(result.clearedPartitions).toHaveLength(5)
  })

  it('adds zero retirement binding-store reads on idle prepare and one listBindings read when an adopted partition is retiring', async () => {
    const compatibleIdentity = { ...IDENTITY, executionHostIdentity: 'host-old' }
    const adopted = deriveBrowserRoutePartition(compatibleIdentity)
    const derived = deriveBrowserRoutePartition(IDENTITY)
    bindingStore.set(
      adopted.partition,
      adopted.bindingFingerprint,
      STORAGE_SCOPE,
      derived.bindingFingerprint
    )

    const sessionDeps = {
      validateProfile: () => {},
      getSession: (): BrowserRouteElectronSession => ({
        setProxy: async () => {},
        closeAllConnections: async () => {},
        resolveProxy: async () => `SOCKS5 ${PROXY.host}:${PROXY.port}`
      }),
      setupPolicies: () => {},
      clearPolicies: () => {},
      retirePageAuthority: () => true,
      bindingStore
    }
    const prepareInput = {
      identity: IDENTITY,
      compatibleIdentity,
      storageScope: STORAGE_SCOPE,
      proxyEndpoint: PROXY,
      browserPageId: 'page-perf',
      pageHostGeneration: 1,
      rendererWebContentsId: 1
    }

    const listSpy = vi.spyOn(bindingStore, 'listBindings')
    const findSpy = vi.spyOn(bindingStore, 'findPartitionByFingerprint')

    await resolveBrowserRouteSessionPartitionAfterRetirement(
      sessionDeps,
      prepareInput,
      deriveBrowserRoutePartition,
      () => {}
    )
    expect(listSpy).toHaveBeenCalledTimes(0)
    // Only the resolver's own lookup for `derived.bindingFingerprint` runs (before #53961 fix: 3).
    expect(findSpy).toHaveBeenCalledTimes(1)

    listSpy.mockClear()
    findSpy.mockClear()
    const holdClear = deferred()
    const clearEntered = deferred()
    const deps: BrowserRoutePartitionStorageDependencies = {
      bindings: bindingStore,
      partitionDataRoot: join(dir, 'partitions'),
      isPartitionLive: () => false,
      clearPartitionStorage: async () => {
        clearEntered.resolve()
        await holdClear.promise
      },
      removePartitionDirectory: async () => {}
    }

    const retiring = releaseBrowserRoutePartitionStorage(deps, [adopted.partition])
    await clearEntered.promise

    const resolving = resolveBrowserRouteSessionPartitionAfterRetirement(
      sessionDeps,
      prepareInput,
      deriveBrowserRoutePartition,
      () => {}
    )

    holdClear.resolve()
    await Promise.all([retiring, resolving])

    expect(listSpy).toHaveBeenCalledTimes(1)
  })
})
