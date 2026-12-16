import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  deriveBrowserRoutePartition,
  deriveBrowserRoutePartitionStorageScope
} from './browser-route-identity'
import {
  isBrowserRoutePartitionRetainedByAnyOwner,
  registerBrowserRoutePartitionRetentionProbe,
  retainCookieCopyPartition
} from './browser-route-partition-retention'
import {
  waitForBrowserRoutePartitionRetirement,
  releaseWipedRoutePartition
} from './browser-route-partition-retirement-gate'
import { configureBrowserRoutePartitionBindingsForOrcaProfile } from './browser-route-partition-binding-runtime'
import {
  completeRoutePartitionCleanup,
  pendingRoutePartitionCleanup
} from './browser-route-partition-blocked-cleanup'
import { retireBrowserRoutePartitions } from './browser-route-partition-storage-runtime'
import { BrowserRoutePartitionBindingStore } from './browser-route-partition-binding-store'
import {
  releaseBrowserRoutePartitionStorage,
  type BrowserRoutePartitionStorageDependencies
} from './browser-route-partition-storage-lifecycle'
import { BrowserRouteSessionRegistry } from '../sessions/browser-route-session-registry'
import type { BrowserRouteElectronSession } from '../sessions/browser-route-session-policy'

vi.mock('electron', () => ({}))
vi.mock('../../sessions/profiles/browser-session-registry', () => ({ browserSessionRegistry: {} }))

function deferred<T = void>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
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

describe('route partition storage retirement ownership', () => {
  let dir: string
  let bindingStore: BrowserRoutePartitionBindingStore
  let storageData: Map<string, Set<string>>
  let registry: BrowserRouteSessionRegistry

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-route-retirement-'))
    storageData = new Map()
    let retainCheck = (_partition: string) => false
    bindingStore = new BrowserRoutePartitionBindingStore({
      filePath: join(dir, 'bindings.json'),
      isPartitionRetained: (partition) => retainCheck(partition)
    })
    registry = new BrowserRouteSessionRegistry({
      validateProfile: () => {},
      getSession: (): BrowserRouteElectronSession => ({
        setProxy: async () => {},
        closeAllConnections: async () => {},
        resolveProxy: async () => `SOCKS5 ${PROXY.host}:${PROXY.port}`
      }),
      setupPolicies: ({ partition }) => {
        const jar = storageData.get(partition) ?? new Set<string>()
        jar.add('successor-session')
        storageData.set(partition, jar)
      },
      clearPolicies: () => {},
      retirePageAuthority: () => true,
      bindingStore
    })
    retainCheck = (partition) => registry.isPartitionRetained(partition)
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  function seedIdleBinding(): string {
    const derived = deriveBrowserRoutePartition(IDENTITY)
    bindingStore.set(derived.partition, derived.bindingFingerprint, STORAGE_SCOPE)
    storageData.set(derived.partition, new Set(['old-session']))
    return derived.partition
  }

  it('holds a retired jar until its last page and copy release it', async () => {
    const partition = seedIdleBinding()
    const unregister = registerBrowserRoutePartitionRetentionProbe((p) =>
      registry.isPartitionRetained(p)
    )
    const handle = await registry.preparePage({
      identity: IDENTITY,
      storageScope: STORAGE_SCOPE,
      proxyEndpoint: PROXY,
      browserPageId: 'page-1',
      pageHostGeneration: 1,
      rendererWebContentsId: 10
    })
    const releaseCopy = retainCookieCopyPartition(partition)
    configureBrowserRoutePartitionBindingsForOrcaProfile({
      orcaProfileId: IDENTITY.orcaProfileId,
      profileDirectory: dir
    })
    try {
      const retired = await retireBrowserRoutePartitions([partition], 'ssh profile removal', {
        bindings: bindingStore,
        partitionDataRoot: join(dir, 'partitions'),
        isPartitionLive: isBrowserRoutePartitionRetainedByAnyOwner,
        clearPartitionStorage: async (p) => {
          storageData.delete(p)
        },
        removePartitionDirectory: async () => {},
        completePartitionCleanup: completeRoutePartitionCleanup
      })
      expect(retired.livePartitions).toEqual([partition])
      expect(await pendingRoutePartitionCleanup()).toEqual([partition])
      handle.release()
      expect(storageData.has(partition)).toBe(true)
      releaseCopy()
      await waitForBrowserRoutePartitionRetirement(partition)
      expect(await pendingRoutePartitionCleanup()).toEqual([])
      expect(bindingStore.get(partition)).toBeNull()
      expect(storageData.has(partition)).toBe(false)
    } finally {
      unregister()
      releaseWipedRoutePartition(partition)
      releaseCopy()
    }
  })

  it('an old retirement held mid-cleanup does not wipe a successor prepared on the same partition', async () => {
    const partition = seedIdleBinding()
    const holdClear = deferred()
    const clearEntered = deferred()
    const released: string[] = []

    const deps: BrowserRoutePartitionStorageDependencies = {
      bindings: bindingStore,
      partitionDataRoot: join(dir, 'partitions'),
      isPartitionLive: (p) => registry.isPartitionRetained(p),
      clearPartitionStorage: async (p) => {
        clearEntered.resolve()
        await holdClear.promise
        storageData.delete(p)
      },
      removePartitionDirectory: async () => {},
      releaseRetiredPartitions: (partitions) => {
        released.push(...partitions)
      }
    }

    const retiring = releaseBrowserRoutePartitionStorage(deps, [partition])
    await clearEntered.promise

    // While the old retirement is held, a new route prepares on the same partition identity.
    const preparing = registry.preparePage({
      identity: IDENTITY,
      storageScope: STORAGE_SCOPE,
      proxyEndpoint: PROXY,
      browserPageId: 'page-1',
      pageHostGeneration: 1,
      rendererWebContentsId: 10
    })

    holdClear.resolve()
    const [releaseResult, handle] = await Promise.all([retiring, preparing])

    expect(releaseResult.failures).toEqual([])
    expect(handle.partition).toBe(partition)
    // Successor's binding and session data must survive intact after both settle.
    expect(bindingStore.get(partition)).not.toBeNull()
    expect(storageData.get(partition)?.has('successor-session')).toBe(true)
    expect(registry.isPartitionRetained(partition)).toBe(true)
    expect(released).toEqual([partition])
    handle.release()
  })

  it('overlapping retirements serialize and hold restore release until every overlap finishes', async () => {
    const partition = seedIdleBinding()
    const firstHold = deferred()
    const firstEntered = deferred()
    const events: string[] = []
    let calls = 0

    const deps: BrowserRoutePartitionStorageDependencies = {
      bindings: bindingStore,
      partitionDataRoot: join(dir, 'partitions'),
      isPartitionLive: (p) => registry.isPartitionRetained(p),
      clearPartitionStorage: async () => {
        const call = ++calls
        events.push(`clear-start-${call}`)
        if (call === 1) {
          firstEntered.resolve()
          await firstHold.promise
        }
        events.push(`clear-end-${call}`)
      },
      removePartitionDirectory: async () => {},
      releaseRetiredPartitions: (partitions) => {
        events.push(`release-${partitions.join(',')}`)
      }
    }

    const first = releaseBrowserRoutePartitionStorage(deps, [partition])
    await firstEntered.promise
    const second = releaseBrowserRoutePartitionStorage(deps, [partition])
    firstHold.resolve()
    await Promise.all([first, second])

    expect(events).toEqual([
      'clear-start-1',
      'clear-end-1',
      'clear-start-2',
      'clear-end-2',
      `release-${partition}`
    ])
  })

  it('prepare waits for a retiring partition found through its alias binding before admitting the derived partition', async () => {
    const compatibleIdentity = { ...IDENTITY, executionHostIdentity: 'host-old' }
    const adopted = deriveBrowserRoutePartition(compatibleIdentity)
    const derived = deriveBrowserRoutePartition(IDENTITY)
    bindingStore.set(
      adopted.partition,
      adopted.bindingFingerprint,
      STORAGE_SCOPE,
      derived.bindingFingerprint
    )

    const holdClear = deferred()
    const clearEntered = deferred()
    const deps: BrowserRoutePartitionStorageDependencies = {
      bindings: bindingStore,
      partitionDataRoot: join(dir, 'partitions'),
      isPartitionLive: (p) => registry.isPartitionRetained(p),
      clearPartitionStorage: async () => {
        clearEntered.resolve()
        await holdClear.promise
      },
      removePartitionDirectory: async () => {}
    }

    const retiring = releaseBrowserRoutePartitionStorage(deps, [adopted.partition])
    await clearEntered.promise

    const preparing = registry.preparePage({
      identity: IDENTITY,
      compatibleIdentity,
      storageScope: STORAGE_SCOPE,
      proxyEndpoint: PROXY,
      browserPageId: 'page-after-adopted-retire',
      pageHostGeneration: 1,
      rendererWebContentsId: 13
    })

    holdClear.resolve()
    const [, handle] = await Promise.all([retiring, preparing])

    expect(handle.partition).toBe(derived.partition)
    expect(bindingStore.get(adopted.partition)).toBeNull()
    expect(bindingStore.get(derived.partition)).not.toBeNull()
    handle.release()
  })
})
