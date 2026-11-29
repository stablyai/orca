import { afterEach, expect, it, vi } from 'vitest'
import type { PluginCatalogRepositoryStore } from './plugin-catalog-repository'
import type { PluginMarketplaceStore } from './plugin-marketplace-store'
import type { PluginMarketplaceTeamPolicy } from './plugin-marketplace-team-policy'
import {
  reclaimUnlistedCatalogs,
  UnlistedCatalogReclaimer
} from './plugin-marketplace-unlisted-reclaim'

const ALPHA = 'a'.repeat(32)
const BETA = 'b'.repeat(32)

afterEach(() => {
  vi.useRealTimers()
})

function fixture(snapshotIds: string[]) {
  const snapshots = new Set(snapshotIds)
  const managed = new Set<string>()
  const store = {
    snapshotSourceIds: async () => [...snapshots],
    listSources: async () => [],
    registeredSource: () => undefined,
    clearSnapshot: vi.fn(async (sourceId: string) => {
      snapshots.delete(sourceId)
    })
  } as unknown as PluginMarketplaceStore
  const policy = {
    hasPolicy: () => true,
    isManaged: (sourceId: string) => managed.has(sourceId)
  } as unknown as PluginMarketplaceTeamPolicy
  const remove = vi.fn(async (_sourceId: string, stillRemove: () => boolean) => stillRemove())
  const repositories = { remove } as unknown as PluginCatalogRepositoryStore
  const whileRemoving = (
    _sourceId: string,
    reclaim: (repositories: PluginCatalogRepositoryStore | null) => Promise<boolean>
  ) => reclaim(repositories)
  return { snapshots, managed, store, policy, remove, whileRemoving }
}

it('keeps reclaiming other catalogs after one removal fails', async () => {
  const f = fixture([ALPHA, BETA])
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  f.remove.mockRejectedValueOnce(new Error('directory busy'))

  expect(await reclaimUnlistedCatalogs(f.store, f.policy, f.whileRemoving)).toEqual({
    reclaimed: 1,
    failed: 1
  })
  // The failed catalog keeps its snapshot, so the next reconciliation still finds it.
  expect([...f.snapshots]).toEqual([ALPHA])
})

it('deletes nothing when the catalog is authorized again before its repository is removed', async () => {
  const f = fixture([ALPHA])
  f.remove.mockImplementationOnce(async (_sourceId, stillRemove) => {
    f.managed.add(ALPHA) // The policy lists the catalog again while the removal waits.
    return stillRemove()
  })

  expect(await reclaimUnlistedCatalogs(f.store, f.policy, f.whileRemoving)).toEqual({
    reclaimed: 0,
    failed: 0
  })
  expect(f.store.clearSnapshot).not.toHaveBeenCalled()
  expect([...f.snapshots]).toEqual([ALPHA])
})

it('retries a transient removal failure in the same session and prunes after it', async () => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const f = fixture([ALPHA])
  f.remove.mockRejectedValueOnce(new Error('directory busy'))
  const afterReclaim = vi.fn()
  const reclaimer = new UnlistedCatalogReclaimer(
    f.store,
    f.policy,
    f.whileRemoving,
    afterReclaim,
    [1_000]
  )

  await reclaimer.reconcile()
  expect([...f.snapshots]).toEqual([ALPHA])
  expect(afterReclaim).not.toHaveBeenCalled()

  await vi.advanceTimersByTimeAsync(1_000)
  expect(f.remove).toHaveBeenCalledTimes(2)
  expect([...f.snapshots]).toEqual([])
  expect(afterReclaim).toHaveBeenCalledTimes(1)
})
