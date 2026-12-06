import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { OrcaCloudCapabilities } from '../../../shared/orca-profiles/orca-cloud-capabilities'
import type { PluginMarketplaceGitSource } from '../../../shared/plugins/catalog/plugin-marketplace'
import { marketplaceSourceId, PluginMarketplaceStore } from './plugin-marketplace-store'
import { PluginMarketplaceTeamPolicy } from './plugin-marketplace-team-policy'
import {
  reclaimUnlistedCatalogs,
  UnlistedCatalogReclaimer
} from './plugin-marketplace-unlisted-reclaim'

const catalog = (name: string): PluginMarketplaceGitSource => ({
  kind: 'git',
  url: `https://example.invalid/acme/${name}.git`,
  ref: 'main'
})
const ALPHA_SOURCE = catalog('alpha')
const ALPHA = marketplaceSourceId(ALPHA_SOURCE)
const BETA = marketplaceSourceId(catalog('beta'))
const roots: string[] = []

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

/** Team catalogs with snapshots on disk that the loaded policy no longer lists. */
async function fixture(names: string[]) {
  const root = await mkdtemp(join(tmpdir(), 'orca-unlisted-reclaim-'))
  roots.push(root)
  const store = new PluginMarketplaceStore(root)
  for (const name of names) {
    const source = catalog(name)
    await store.writeSnapshot({
      source: { id: marketplaceSourceId(source), source, addedAt: 1 },
      marketplaceCommit: 'c'.repeat(40),
      marketplace: { name, owner: 'acme', plugins: [] }
    })
  }
  let capabilities: OrcaCloudCapabilities | undefined = {
    flags: {},
    refreshedAt: 1,
    teamPolicy: { orgIds: ['org_test'], internalCatalogs: [] }
  }
  const policy = new PluginMarketplaceTeamPolicy(() => capabilities)
  /** Replaces the team catalogs the loaded policy lists. */
  const authorize = (...sources: PluginMarketplaceGitSource[]): void => {
    capabilities = {
      flags: {},
      refreshedAt: 1,
      teamPolicy: { orgIds: ['org_test'], internalCatalogs: sources }
    }
  }
  const unloadPolicy = (): void => {
    capabilities = undefined
  }
  const refreshes = {
    settled: vi.fn(async (_sourceId: string) => undefined),
    active: vi.fn((): readonly string[] => [])
  }
  const clear = vi.spyOn(store, 'clearSnapshot')
  const snapshots = async () => (await store.snapshotSourceIds()).sort()
  return { store, policy, authorize, unloadPolicy, refreshes, clear, snapshots }
}

it('reclaims a dropped team catalog after its in-flight refresh, but not a registered one', async () => {
  const f = await fixture(['alpha', 'beta'])
  await f.store.addSource(catalog('beta'))

  expect(await reclaimUnlistedCatalogs(f.store, f.policy, f.refreshes)).toEqual({
    reclaimed: 1,
    failed: 0
  })
  expect(f.refreshes.settled).toHaveBeenCalledWith(ALPHA)
  expect(f.refreshes.settled.mock.invocationCallOrder[0]).toBeLessThan(
    f.clear.mock.invocationCallOrder[0]
  )
  expect(await f.snapshots()).toEqual([BETA])
})

it('reclaims a dropped team catalog whose first refresh writes its snapshot during the wait', async () => {
  const f = await fixture([])
  f.refreshes.active.mockReturnValue([ALPHA])
  f.refreshes.settled.mockImplementationOnce(async () => {
    // The first refresh finishes after the policy dropped the catalog and writes its snapshot.
    await f.store.writeSnapshot({
      source: { id: ALPHA, source: ALPHA_SOURCE, addedAt: 1 },
      marketplaceCommit: 'c'.repeat(40),
      marketplace: { name: 'alpha', owner: 'acme', plugins: [] }
    })
  })

  expect(await reclaimUnlistedCatalogs(f.store, f.policy, f.refreshes)).toEqual({
    reclaimed: 1,
    failed: 0
  })
  expect(await f.snapshots()).toEqual([])
})

it('reclaims a first refresh that publishes and retires between the two observations', async () => {
  const f = await fixture([])
  let publishing: Promise<unknown> | undefined
  // The refresh publishes its snapshot and retires right after whichever observation comes first.
  const publish = (): Promise<unknown> =>
    (publishing ??= f.store.writeSnapshot({
      source: { id: ALPHA, source: ALPHA_SOURCE, addedAt: 1 },
      marketplaceCommit: 'c'.repeat(40),
      marketplace: { name: 'alpha', owner: 'acme', plugins: [] }
    }))
  f.refreshes.active.mockImplementation(() => {
    if (publishing) {
      return []
    }
    void publish()
    return [ALPHA]
  })
  const listSnapshots = PluginMarketplaceStore.prototype.snapshotSourceIds.bind(f.store)
  vi.spyOn(f.store, 'snapshotSourceIds').mockImplementation(async () => {
    if (publishing) {
      await publishing
      return listSnapshots()
    }
    const ids = await listSnapshots()
    await publish()
    return ids
  })

  expect(await reclaimUnlistedCatalogs(f.store, f.policy, f.refreshes)).toEqual({
    reclaimed: 1,
    failed: 0
  })
  expect(await listSnapshots()).toEqual([])
})

it('reclaims nothing without a loaded team policy', async () => {
  const f = await fixture(['alpha'])
  f.unloadPolicy()

  expect(await reclaimUnlistedCatalogs(f.store, f.policy, f.refreshes)).toEqual({
    reclaimed: 0,
    failed: 0
  })
  expect(await f.snapshots()).toEqual([ALPHA])
})

it('keeps reclaiming other catalogs after one removal fails', async () => {
  const f = await fixture(['alpha', 'beta'])
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const realClear = PluginMarketplaceStore.prototype.clearSnapshot.bind(f.store)
  f.clear.mockImplementation((sourceId) =>
    sourceId === ALPHA ? Promise.reject(new Error('file busy')) : realClear(sourceId)
  )

  expect(await reclaimUnlistedCatalogs(f.store, f.policy, f.refreshes)).toEqual({
    reclaimed: 1,
    failed: 1
  })
  // The failed catalog keeps its snapshot, so the next reconciliation still finds it.
  expect(await f.snapshots()).toEqual([ALPHA])
})

it('deletes nothing when the catalog is authorized again while its refresh finishes', async () => {
  const f = await fixture(['alpha'])
  f.refreshes.settled.mockImplementationOnce(async () => {
    f.authorize(ALPHA_SOURCE) // The policy lists the catalog again during the wait.
  })

  expect(await reclaimUnlistedCatalogs(f.store, f.policy, f.refreshes)).toEqual({
    reclaimed: 0,
    failed: 0
  })
  expect(f.clear).not.toHaveBeenCalled()
  expect(await f.snapshots()).toEqual([ALPHA])
})

it('retries a transient removal failure in the same session and prunes after it', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const f = await fixture(['alpha'])
  f.clear.mockRejectedValueOnce(new Error('file busy'))
  const prune = vi.fn(async () => undefined)
  const reclaimer = new UnlistedCatalogReclaimer(f.store, f.policy, f.refreshes, prune, [1_000])

  await reclaimer.reconcile()
  expect(await f.snapshots()).toEqual([ALPHA])
  expect(prune).not.toHaveBeenCalled()

  await vi.advanceTimersByTimeAsync(1_000)
  vi.useRealTimers()
  await vi.waitFor(() => expect(prune).toHaveBeenCalledTimes(1))
  expect(f.clear).toHaveBeenCalledTimes(2)
  expect(await f.snapshots()).toEqual([])
})

it('retries in the same session when listing snapshots fails', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const f = await fixture(['alpha'])
  vi.spyOn(f.store, 'snapshotSourceIds').mockRejectedValueOnce(new Error('directory busy'))
  const prune = vi.fn(async () => undefined)
  const reclaimer = new UnlistedCatalogReclaimer(f.store, f.policy, f.refreshes, prune, [1_000])

  await reclaimer.reconcile()
  expect(await f.snapshots()).toEqual([ALPHA])
  expect(vi.getTimerCount()).toBe(1)

  await vi.advanceTimersByTimeAsync(1_000)
  vi.useRealTimers()
  await vi.waitFor(() => expect(prune).toHaveBeenCalledTimes(1))
  expect(await f.snapshots()).toEqual([])
})

it('retries a failed prune after the snapshot that needed it is gone', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const f = await fixture(['alpha'])
  const prune = vi.fn(async () => undefined).mockRejectedValueOnce(new Error('cache busy'))
  const reclaimer = new UnlistedCatalogReclaimer(
    f.store,
    f.policy,
    f.refreshes,
    prune,
    [1_000, 2_000]
  )

  await reclaimer.reconcile()
  expect(await f.snapshots()).toEqual([])
  expect(prune).toHaveBeenCalledTimes(1)

  // Nothing is left to reclaim, but the pending prune still runs on the retry schedule.
  await vi.advanceTimersByTimeAsync(1_000)
  await vi.waitFor(() => expect(prune).toHaveBeenCalledTimes(2))
  // Once the prune succeeds nothing is pending, so no further retry is scheduled.
  await new Promise((resolve) => setImmediate(resolve))
  expect(vi.getTimerCount()).toBe(0)
})

it('retries a newer failed prune even when an older prune finishes after its reclaim', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const f = await fixture(['alpha', 'beta'])
  f.authorize(catalog('beta'))
  const older = Promise.withResolvers<void>()
  const newer = Promise.withResolvers<void>()
  const prune = vi
    .fn<() => Promise<void>>()
    .mockReturnValueOnce(older.promise)
    .mockReturnValueOnce(newer.promise)
    .mockResolvedValue(undefined)
  const reclaimer = new UnlistedCatalogReclaimer(
    f.store,
    f.policy,
    f.refreshes,
    prune,
    [1_000, 1_000]
  )

  // The older attempt reclaims alpha and its prune sweep is still in flight.
  const first = reclaimer.reconcile()
  await vi.waitFor(() => expect(prune).toHaveBeenCalledTimes(1))
  // The policy drops beta; the newer attempt reclaims it and starts its own prune.
  f.authorize()
  const second = reclaimer.reconcile()
  await vi.waitFor(() => expect(prune).toHaveBeenCalledTimes(2))
  expect(await f.snapshots()).toEqual([])
  // The older sweep succeeds, but it began before beta was removed; the newer one fails.
  older.resolve()
  await first
  newer.reject(new Error('cache busy'))
  await second

  // With no further refresh or policy change, the retry still prunes beta's artwork.
  expect(vi.getTimerCount()).toBe(1)
  await vi.advanceTimersByTimeAsync(1_000)
  await vi.waitFor(() => expect(prune).toHaveBeenCalledTimes(3))
  await new Promise((resolve) => setImmediate(resolve))
  expect(vi.getTimerCount()).toBe(0)
})
