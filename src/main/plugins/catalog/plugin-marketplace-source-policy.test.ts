import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { PluginMarketplaceService } from './plugin-marketplace-service'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

it('does not fetch a catalog until the user adds one', async () => {
  const pluginsDataDir = await mkdtemp(join(tmpdir(), 'orca-marketplace-'))
  roots.push(pluginsDataDir)
  const fetcher = vi.fn(async () => ({
    marketplaceCommit: 'a'.repeat(40),
    marketplace: { name: 'Acme plugins', owner: 'acme', plugins: [] }
  }))
  const marketplace = new PluginMarketplaceService({ pluginsDataDir, fetcher })

  await expect(marketplace.listSources()).resolves.toEqual([])
  await expect(marketplace.listPlugins()).resolves.toEqual([])
  expect(fetcher).not.toHaveBeenCalled()

  await marketplace.addSource({
    kind: 'git',
    url: 'https://github.com/acme/plugins.git',
    ref: 'main'
  })
  expect(fetcher).toHaveBeenCalledTimes(1)
})
