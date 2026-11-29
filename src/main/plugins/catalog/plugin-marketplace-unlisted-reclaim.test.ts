import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { OrcaCloudCapabilities } from '../../../shared/orca-profiles/orca-cloud-capabilities'
import type { PluginMarketplaceGitSource } from '../../../shared/plugins/catalog/plugin-marketplace'
import { PluginCatalogRepositoryStore } from './plugin-catalog-repository'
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
  const capabilities: OrcaCloudCapabilities = {
    flags: {},
    refreshedAt: 1,
    teamPolicy: { orgIds: ['org_test'], internalCatalogs: [] }
  }
  const policy = new PluginMarketplaceTeamPolicy(() => capabilities)
  const authorize = (source: PluginMarketplaceGitSource): void => {
    capabilities.teamPolicy = { orgIds: ['org_test'], internalCatalogs: [source] }
  }
  const repositories = new PluginCatalogRepositoryStore(root)
  const realRemove = repositories.remove.bind(repositories)
  const remove = vi.spyOn(repositories, 'remove')
  const whileRemoving = (
    _sourceId: string,
    reclaim: (repositories: PluginCatalogRepositoryStore | null) => Promise<boolean>
  ) => reclaim(repositories)
  const snapshots = async () => (await store.snapshotSourceIds()).sort()
  return { store, policy, authorize, remove, realRemove, whileRemoving, snapshots }
}

it('keeps reclaiming other catalogs after one removal fails', async () => {
  const f = await fixture(['alpha', 'beta'])
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  f.remove.mockImplementation((sourceId, stillRemove) =>
    sourceId === ALPHA
      ? Promise.reject(new Error('directory busy'))
      : f.realRemove(sourceId, stillRemove)
  )

  expect(await reclaimUnlistedCatalogs(f.store, f.policy, f.whileRemoving)).toEqual({
    reclaimed: 1,
    failed: 1
  })
  // The failed catalog keeps its snapshot, so the next reconciliation still finds it.
  expect(await f.snapshots()).toEqual([ALPHA])
  expect(await f.store.readSnapshot(BETA)).toBeNull()
})

it('deletes nothing when the catalog is authorized again before its repository is removed', async () => {
  const f = await fixture(['alpha'])
  f.remove.mockImplementationOnce((sourceId, stillRemove) => {
    f.authorize(ALPHA_SOURCE) // The policy lists the catalog again while the removal waits.
    return f.realRemove(sourceId, stillRemove)
  })

  expect(await reclaimUnlistedCatalogs(f.store, f.policy, f.whileRemoving)).toEqual({
    reclaimed: 0,
    failed: 0
  })
  expect(await f.snapshots()).toEqual([ALPHA])
  expect(await f.store.readSnapshot(ALPHA)).not.toBeNull()
})

it('retries a transient removal failure in the same session and prunes after it', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const f = await fixture(['alpha'])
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
  expect(await f.snapshots()).toEqual([ALPHA])
  expect(afterReclaim).not.toHaveBeenCalled()

  await vi.advanceTimersByTimeAsync(1_000)
  vi.useRealTimers()
  await vi.waitFor(() => expect(afterReclaim).toHaveBeenCalledTimes(1))
  expect(f.remove).toHaveBeenCalledTimes(2)
  expect(await f.snapshots()).toEqual([])
})
