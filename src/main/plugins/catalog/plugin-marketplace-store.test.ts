import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { PluginMarketplaceGitSource } from '../../../shared/plugins/catalog/plugin-marketplace'
import { marketplaceSourceId, PluginMarketplaceStore } from './plugin-marketplace-store'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

const catalog = (name: string): PluginMarketplaceGitSource => ({
  kind: 'git',
  url: `https://example.invalid/acme/${name}.git`,
  ref: 'main'
})

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'orca-marketplace-store-'))
  roots.push(root)
  const directory = join(root, 'marketplaces', 'snapshots')
  await mkdir(directory, { recursive: true })
  /** Writes a snapshot file the way an older build did. */
  const writeOlder = async (name: string, schemaVersion: 1 | 2): Promise<string> => {
    const source = catalog(name)
    const id = marketplaceSourceId(source)
    const file = join(directory, schemaVersion === 2 ? `${id}.v2.json` : `${id}.json`)
    const snapshot = {
      schemaVersion,
      sourceId: id,
      source,
      marketplaceCommit: 'c'.repeat(40),
      fetchedAt: 1,
      marketplace: { name, owner: 'acme', plugins: [] }
    }
    await writeFile(file, JSON.stringify(snapshot))
    return id
  }
  return { root, directory, writeOlder, files: async () => (await readdir(directory)).sort() }
}

it('reads a v2 snapshot until a refresh writes the v3 one that replaces it', async () => {
  const f = await fixture()
  const id = await f.writeOlder('alpha', 2)
  const store = new PluginMarketplaceStore(f.root)
  expect((await store.readSnapshot(id))?.schemaVersion).toBe(2)

  await store.writeSnapshot({
    source: { id, source: catalog('alpha'), addedAt: 1 },
    marketplaceCommit: 'c'.repeat(40),
    marketplace: { name: 'alpha', owner: 'acme', plugins: [] }
  })

  expect(await f.files()).toEqual([`${id}.v3.json`])
  expect((await new PluginMarketplaceStore(f.root).readSnapshot(id))?.schemaVersion).toBe(3)
})

it('lists every catalog with a snapshot and clears all of one catalog’s files', async () => {
  const f = await fixture()
  const alpha = await f.writeOlder('alpha', 1)
  await f.writeOlder('alpha', 2)
  const beta = await f.writeOlder('beta', 2)
  const store = new PluginMarketplaceStore(f.root)

  expect((await store.snapshotSourceIds()).sort()).toEqual([alpha, beta].sort())

  await store.clearSnapshot(alpha)
  expect(await store.snapshotSourceIds()).toEqual([beta])
  expect(await store.readSnapshot(alpha)).toBeNull()
})
