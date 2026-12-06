import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PluginMarketplaceEntry } from '../../../shared/plugins/catalog/plugin-marketplace'
import { pluginGitSupportsBlobFetch } from '../../../shared/plugins/installation/plugin-git-arguments'
import type * as GitRepository from '../installation/plugin-git-repository'
import { catalogEntryFixture, pngImageBytes } from './plugin-catalog-image.test-fixture'
import { fetchPluginMarketplace } from './plugin-marketplace-fetch'
import { marketplaceSourceId } from './plugin-marketplace-store'

const reads = vi.hoisted((): boolean[] => [])

vi.mock('../installation/plugin-git-repository', async (importOriginal) => {
  const actual = await importOriginal<typeof GitRepository>()
  return {
    ...actual,
    // Why: the SSH test server stands in for an HTTPS host, which reads blobless.
    pluginGitUrlResolvesToHttps: async () => true,
    // Records each pass of the read; a pass without a blob fetcher is the full-download fallback.
    readPluginGitCommit: ((input, read) =>
      actual.readPluginGitCommit(input, (repository, commit, blobFetcher) => {
        reads.push(blobFetcher !== undefined)
        return read(repository, commit, blobFetcher)
      })) satisfies typeof actual.readPluginGitCommit
  }
})

const SHIM = join(__dirname, 'plugin-private-marketplace-ssh-shim.cjs')
const ENV_KEYS = ['GIT_SSH_COMMAND', 'GIT_SSH_VARIANT', 'ORCA_TEST_SSH_REPOSITORIES'] as const
const CATALOG_URL = 'ssh://git@orca.test/catalog.git'
const MIB = 1024 * 1024
const savedEnv = new Map<string, string | undefined>()
// Why gated: older Git has no blob fetch, so every read is a full download by design.
const BLOB_FETCH = pluginGitSupportsBlobFetch(execFileSync('git', ['version']).toString())
let root: string

beforeEach(async () => {
  reads.length = 0
  for (const key of ENV_KEYS) {
    savedEnv.set(key, process.env[key])
  }
  root = await mkdtemp(join(tmpdir(), 'orca-monorepo-discovery-'))
})

afterEach(async () => {
  for (const [key, value] of savedEnv) {
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
  await rm(root, { recursive: true, force: true })
})

/** A monorepo catalog whose 12 plugins declare no images; their manifests name about 120 MiB. */
async function createMonorepoCatalog(server: string): Promise<void> {
  const plugins: PluginMarketplaceEntry[] = []
  for (let plugin = 0; plugin < 12; plugin++) {
    const prefix = `plugins/p${plugin}`
    const shots = Array.from({ length: 6 }, (_, index) => `shot-${index}.png`)
    await mkdir(join(server, prefix), { recursive: true })
    await writeFile(join(server, prefix, 'icon.png'), pngImageBytes(256, 256, 16 * 1024, plugin))
    await writeFile(join(server, prefix, 'cover.png'), pngImageBytes(1600, 1000, MIB, plugin))
    for (const [index, shot] of shots.entries()) {
      const bytes = pngImageBytes(1600, 1000, 1.5 * MIB, plugin * 6 + index)
      await writeFile(join(server, prefix, shot), bytes)
    }
    await writeFile(
      join(server, prefix, 'orca-plugin.json'),
      JSON.stringify({
        icon: 'icon.png',
        cover: { path: 'cover.png', alt: 'Cover' },
        screenshots: shots.map((path) => ({ path, alt: 'Screenshot' }))
      })
    )
    plugins.push(
      catalogEntryFixture(`acme.p${plugin}`, {
        kind: 'git',
        url: CATALOG_URL,
        ref: 'main',
        path: prefix
      })
    )
  }
  await writeFile(
    join(server, 'orca-catalog.json'),
    JSON.stringify({ catalogVersion: 2, name: 'Acme', owner: 'acme', plugins })
  )
  const git = (...args: string[]): void => {
    execFileSync('git', ['-C', server, ...args], { stdio: 'ignore' })
  }
  git('add', '.')
  git(
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@t',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'catalog'
  )
  git('config', 'uploadpack.allowFilter', 'true')
}

// Why 120 s: the test writes, commits and clones a catalog of about 120 MiB over the SSH test server.
it.skipIf(!BLOB_FETCH)(
  'discovers monorepo images within the batched cap, without a full-download fallback',
  async () => {
    const server = join(root, 'server')
    execFileSync('git', ['init', '--quiet', '--initial-branch=main', server])
    await createMonorepoCatalog(server)
    const node = process.execPath.replaceAll('\\', '/')
    process.env.GIT_SSH_COMMAND = `"${node}" "${SHIM.replaceAll('\\', '/')}"`
    process.env.GIT_SSH_VARIANT = 'ssh'
    process.env.ORCA_TEST_SSH_REPOSITORIES = JSON.stringify({ '/catalog.git': server })
    const source = { kind: 'git' as const, url: CATALOG_URL, ref: 'main' }

    const fetched = await fetchPluginMarketplace({
      id: marketplaceSourceId(source),
      source,
      addedAt: 1
    })

    // One blobless pass: discovery never asked for more than the retained cap allows.
    expect(reads).toEqual([true])
    const declared = fetched.marketplace.plugins.map((plugin) => plugin.releases?.[0]?.images)
    expect(declared.every((images) => images?.icon && images.cover)).toBe(true)
    const keptBytes = (fetched.images ?? []).reduce((total, bytes) => total + bytes.byteLength, 0)
    expect(keptBytes).toBeLessThanOrEqual(64 * MIB)
    expect(declared.flatMap((images) => images?.screenshots ?? []).length).toBeLessThan(12 * 6)
  },
  120_000
)
