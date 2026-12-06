import { beforeEach, expect, it, vi } from 'vitest'
import type * as GitRefResolution from '../installation/plugin-git-ref-resolution'
import type * as GitRepository from '../installation/plugin-git-repository'
import { fetchPluginMarketplace } from './plugin-marketplace-fetch'
import {
  marketplaceSourceId,
  type PluginMarketplaceCachedSnapshot
} from './plugin-marketplace-store'

const git = vi.hoisted(() => ({
  resolveCommit: vi.fn<() => Promise<string>>(),
  readCommit: vi.fn<() => Promise<never>>()
}))

vi.mock('../installation/plugin-git-ref-resolution', async (importOriginal) => ({
  ...(await importOriginal<typeof GitRefResolution>()),
  resolvePluginGitRefCommit: git.resolveCommit
}))
vi.mock('../installation/plugin-git-repository', async (importOriginal) => ({
  ...(await importOriginal<typeof GitRepository>()),
  pluginGitUrlResolvesToHttps: async () => true,
  readPluginGitCommit: git.readCommit
}))

const COMMIT = 'c'.repeat(40)
const SOURCE = {
  kind: 'git' as const,
  url: 'https://example.invalid/acme/catalog.git',
  ref: 'main'
}
const REGISTERED = { id: marketplaceSourceId(SOURCE), source: SOURCE, addedAt: 1 }

function snapshot(schemaVersion: 2 | 3): PluginMarketplaceCachedSnapshot {
  return {
    schemaVersion,
    sourceId: REGISTERED.id,
    source: SOURCE,
    marketplaceCommit: COMMIT,
    fetchedAt: 1,
    marketplace: { name: 'Acme', owner: 'acme', plugins: [] }
  }
}

beforeEach(() => {
  git.resolveCommit.mockReset().mockResolvedValue(COMMIT)
  git.readCommit.mockReset().mockRejectedValue(new Error('cloned'))
})

it('keeps a v3 snapshot whose commit is unchanged without cloning', async () => {
  const cached = snapshot(3)

  const fetched = await fetchPluginMarketplace(REGISTERED, { cachedSnapshot: cached })

  expect(fetched).toEqual({ marketplaceCommit: COMMIT, marketplace: cached.marketplace })
  expect(git.readCommit).not.toHaveBeenCalled()
})

it('re-extracts a v2 snapshot at an unchanged commit, since it may lack covers that fit', async () => {
  await expect(fetchPluginMarketplace(REGISTERED, { cachedSnapshot: snapshot(2) })).rejects.toThrow(
    'cloned'
  )

  expect(git.resolveCommit).not.toHaveBeenCalled()
  expect(git.readCommit).toHaveBeenCalledTimes(1)
})
