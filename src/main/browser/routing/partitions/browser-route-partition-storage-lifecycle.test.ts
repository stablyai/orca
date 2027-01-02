import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
import { BrowserRouteSessionRegistry } from '../sessions/browser-route-session-registry'
import type { BrowserRouteElectronSession } from '../sessions/browser-route-session-policy'

const electronMock = vi.hoisted(() => ({ userData: '' }))
vi.mock('electron', () => {
  const noop = () => {}
  return {
    app: {
      on: noop,
      once: noop,
      removeListener: noop,
      getPath: () => electronMock.userData,
      getAppPath: () => electronMock.userData,
      getVersion: () => '1.0.0',
      isPackaged: false,
      getAppMetrics: () => [],
      exit: noop
    },
    ipcMain: { on: noop, handle: noop, removeHandler: noop, removeListener: noop },
    powerMonitor: { on: noop },
    session: { fromPartition: () => ({}) },
    webContents: { getAllWebContents: () => [], fromId: () => null }
  }
})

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
      proxy: { current: PROXY },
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
      proxy: { current: PROXY },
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

  it('sweeps local SSH jars of deleted profiles on startup only when the saved profile list was read', async () => {
    const keptProfileId = '11111111-1111-4111-8111-111111111111'
    const goneProfileId = '22222222-2222-4222-8222-222222222222'
    const runSweep = async (metaJson: string) => {
      vi.resetModules()
      const profileDir = mkdtempSync(join(tmpdir(), 'orca-ssh-sweep-'))
      electronMock.userData = profileDir
      try {
        writeFileSync(join(profileDir, 'browser-session-meta.json'), metaJson)
        const bindingRuntime = await import('./browser-route-partition-binding-runtime')
        const sshBindings =
          await import('../local-host-partitions/local-ssh-browser-partition-bindings')
        const startup = await import('../../sessions/browser-session-startup')
        const gate = await import('./browser-route-partition-retirement-gate')
        bindingRuntime.configureBrowserRoutePartitionBindingsForOrcaProfile({
          orcaProfileId: 'local-default',
          profileDirectory: profileDir
        })
        const keptDefault = sshBindings.bindLocalSshBrowserPartitionFor(
          'local-default',
          'ssh-1',
          'default'
        ).partition
        const keptIsolated = sshBindings.bindLocalSshBrowserPartitionFor(
          'local-default',
          'ssh-1',
          keptProfileId
        ).partition
        const gone = sshBindings.bindLocalSshBrowserPartitionFor(
          'local-default',
          'ssh-1',
          goneProfileId
        ).partition
        for (const p of [keptDefault, keptIsolated, gone]) {
          mkdirSync(join(profileDir, 'Partitions', p.slice('persist:'.length)), { recursive: true })
        }
        await startup.initializeBrowserSessionsForApp({
          orcaProfileId: 'local-default',
          profileDirectory: profileDir,
          allowUnreadKeychain: false,
          routeMaintenance: true,
          sweepMissingLocalSshProfiles: true,
          listLocalSshTargetIds: async () => ['ssh-1']
        })
        await gate.whenBrowserRoutePartitionsReady()
        const remaining = bindingRuntime.currentBrowserRoutePartitionBindingStore().listBindings()
        const present = (p: string) =>
          remaining.has(p) && existsSync(join(profileDir, 'Partitions', p.slice('persist:'.length)))
        return {
          profilesRead: startup.browserSessionProfilesReadAtStartup(),
          keptDefault: present(keptDefault),
          keptIsolated: present(keptIsolated),
          gone: present(gone)
        }
      } finally {
        rmSync(profileDir, { recursive: true, force: true })
      }
    }

    // A profile file without a profiles list counts as not read and clears nothing.
    expect(await runSweep('{}')).toEqual({
      profilesRead: false,
      keptDefault: true,
      keptIsolated: true,
      gone: true
    })
    // A valid list clears only the deleted profile's jar and keeps default and existing profiles.
    expect(
      await runSweep(
        JSON.stringify({
          profiles: [
            {
              id: keptProfileId,
              scope: 'isolated',
              partition: `persist:orca-browser-session-${keptProfileId}`,
              label: 'Kept',
              source: null
            }
          ]
        })
      )
    ).toEqual({
      profilesRead: true,
      keptDefault: true,
      keptIsolated: true,
      gone: false
    })
  })
})
