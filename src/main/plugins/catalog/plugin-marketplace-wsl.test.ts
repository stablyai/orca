import { isPluginGitUserAct, runWithPluginGitUserAct } from '../installation/plugin-git-runtime'
import { PluginMarketplaceStore } from './plugin-marketplace-store'
import { OFFICIAL_MARKETPLACE_GIT_SOURCE } from '../../../shared/plugins/catalog/plugin-marketplace'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  WslDistroStoppedError,
  WslDistroUnverifiableError
} from '../../wsl/filesystem/wsl-unc-access-gate'
import { PluginMarketplaceService } from './plugin-marketplace-service'
import { createStaleMarketplaceRefresh } from './plugin-marketplace-stale-refresh'
import { readCatalogGitErrorCode } from '../../../shared/plugins/catalog/plugin-catalog-git-error'

it.each([WslDistroStoppedError, WslDistroUnverifiableError])(
  'retries blocked seeds and stale catalogs immediately after %s',
  async (Failure) => {
    const pluginsDataDir = await mkdtemp(join(tmpdir(), 'orca-seed-'))
    let blocked = true
    const service = new PluginMarketplaceService({
      pluginsDataDir,
      fetcher: async () => {
        if (blocked) {
          throw new Failure('Ubuntu')
        }
        return {
          marketplaceCommit: 'a'.repeat(40),
          marketplace: { name: 'Catalog', owner: 'stablyai', plugins: [] }
        }
      }
    })
    try {
      expect(readCatalogGitErrorCode((await service.seedOfficialSource()).error)).toBe(
        'plugin_catalog_wsl_unavailable'
      )
      await expect(service.seedCommunitySource()).rejects.toMatchObject({
        code: 'plugin_catalog_wsl_unavailable'
      })
      const refresh = createStaleMarketplaceRefresh(service)
      await refresh(1000, 100)
      blocked = false
      await refresh(1000, 101)
      expect((await service.listSources())[0]?.marketplace).toBeTruthy()
      expect((await service.seedOfficialSource()).marketplace).toBeTruthy()
      expect((await service.refreshAll()).length).toBe(2)
    } finally {
      await rm(pluginsDataDir, { recursive: true, force: true })
    }
  }
)

it.each([false, true])(
  'shares one user retry after a blocked background refresh (cached %s)',
  async (cached) => {
    const pluginsDataDir = await mkdtemp(join(tmpdir(), 'orca-refresh-'))
    try {
      const store = new PluginMarketplaceStore(pluginsDataDir)
      const source = await store.addSource(OFFICIAL_MARKETPLACE_GIT_SOURCE)
      const marketplace = { name: 'Catalog', owner: 'stablyai', plugins: [] }
      if (cached) {
        await store.writeSnapshot({ source, marketplace, marketplaceCommit: 'a'.repeat(40) })
      }
      const attempts: boolean[] = []
      const service = new PluginMarketplaceService({
        pluginsDataDir,
        store,
        fetcher: async () => {
          const active = isPluginGitUserAct()
          attempts.push(active)
          if (!active) {
            throw new WslDistroStoppedError('Ubuntu')
          }
          return { marketplace, marketplaceCommit: 'b'.repeat(40) }
        }
      })
      const refresh = () => service.refreshSource(source.id)
      const background = refresh().then(
        (state) => state.error,
        (error: unknown) => error
      )
      const clicks = Promise.all([
        runWithPluginGitUserAct(refresh),
        runWithPluginGitUserAct(refresh)
      ])
      expect(readCatalogGitErrorCode(await background)).toBe('plugin_catalog_wsl_unavailable')
      expect((await clicks).map((state) => state.marketplace?.resolvedCommit)).toEqual([
        'b'.repeat(40),
        'b'.repeat(40)
      ])
      expect(attempts).toEqual([false, true])
    } finally {
      await rm(pluginsDataDir, { recursive: true, force: true })
    }
  }
)
