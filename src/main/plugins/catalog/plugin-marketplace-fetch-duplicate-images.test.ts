import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  PLUGIN_CATALOG_FILENAME,
  PLUGIN_CATALOG_VERSION
} from '../../../shared/plugins/catalog/plugin-catalog'
import { readPluginGitCommit } from '../installation/plugin-git-repository'
import type * as GitRepository from '../installation/plugin-git-repository'
import { sha256Hex } from '../media/plugin-image-cache'
import type * as FetchRound from './plugin-catalog-fetch-round'
import { readCatalogRound } from './plugin-catalog-fetch-round'
import { catalogJsonWithImages, paddedPng } from './plugin-catalog-image.test-fixtures'
import { fetchPluginMarketplace } from './plugin-marketplace-fetch'

vi.mock('../installation/plugin-git-repository', async (importOriginal) => ({
  ...(await importOriginal<typeof GitRepository>()),
  readPluginGitCommit: vi.fn()
}))
vi.mock('./plugin-catalog-fetch-round', async (importOriginal) => {
  const actual = await importOriginal<typeof FetchRound>()
  return {
    ...actual,
    pluginGitFetchesBlobsOnDemand: vi.fn(async () => false),
    readCatalogRound: vi.fn(actual.readCatalogRound)
  }
})

const CATALOG_URL = 'https://git.example.com/acme/catalog.git'
let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'orca-catalog-duplicates-'))
  vi.stubEnv('GIT_CEILING_DIRECTORIES', tmpdir())
})

afterEach(async () => {
  vi.unstubAllEnvs()
  vi.mocked(readPluginGitCommit).mockReset()
  vi.mocked(readCatalogRound).mockClear()
  await rm(dir, { recursive: true, force: true })
})

function git(args: string[]): string {
  return execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd: dir })
    .toString()
    .trim()
}

it('loads one path per shared picture each round, and another only when the first fails', async () => {
  const cover = paddedPng(800, 500, 0, 80)
  const covers = Array.from({ length: 20 }, (_, index) => ({
    cover: {
      path: `assets/p${index}/cover.png`,
      alt: `Plugin ${index}`,
      sha256: sha256Hex(cover),
      width: 800,
      height: 500
    }
  }))
  await writeFile(
    join(dir, PLUGIN_CATALOG_FILENAME),
    JSON.stringify({ catalogVersion: PLUGIN_CATALOG_VERSION, ...catalogJsonWithImages(covers) })
  )
  for (const [index, { cover: image }] of covers.entries()) {
    await mkdir(join(dir, `assets/p${index}`), { recursive: true })
    // The first plugin's file is another picture than the hash it declares.
    await writeFile(join(dir, image.path), index === 0 ? paddedPng(800, 500, 1, 80) : cover)
  }
  git(['init', '--quiet'])
  git(['add', '.'])
  git(['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--quiet', '-m', 'x'])
  const commit = git(['rev-parse', 'HEAD'])
  vi.mocked(readPluginGitCommit).mockImplementation(async (_input, read) => ({
    commit,
    value: await read(dir, commit, undefined)
  }))

  const fetched = await fetchPluginMarketplace({
    id: '0'.repeat(32),
    source: { kind: 'git', url: CATALOG_URL, ref: 'main' },
    addedAt: 0
  })

  const loaded = vi
    .mocked(readCatalogRound)
    .mock.calls.flatMap(([, reads]) => reads.map((read) => read.path))
  expect(loaded).toEqual(['assets/p0/cover.png', 'assets/p1/cover.png'])
  expect(fetched.marketplace.plugins[0]?.releases?.[0]?.images).toBeUndefined()
  expect(
    fetched.marketplace.plugins.slice(1).map((plugin) => plugin.releases?.[0]?.images?.cover?.path)
  ).toEqual(covers.slice(1).map(({ cover: image }) => image.path))
  expect(fetched.images).toEqual([cover])
})
