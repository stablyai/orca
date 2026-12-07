import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PluginMarketplaceEntry } from '../../../shared/plugins/catalog/plugin-marketplace'
import { pluginGitSupportsBlobFetch } from '../../../shared/plugins/installation/plugin-git-arguments'
import type * as GitRepository from '../installation/plugin-git-repository'
import {
  catalogEntryFixture,
  catalogImageFixture,
  pngImageBytes
} from './plugin-catalog-image.test-fixture'
import { fetchPluginMarketplace } from './plugin-marketplace-fetch'
import { marketplaceSourceId } from './plugin-marketplace-store'

const reads = vi.hoisted((): boolean[] => [])
/** Blob fetches on the blobless pass: one for the index, then one per fetch round. */
const fetches = vi.hoisted(() => ({ count: 0 }))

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
        const counted: GitRepository.PluginGitObjectFetcher | undefined = blobFetcher && {
          fetchObjects: (objects) => {
            fetches.count++
            return blobFetcher.fetchObjects(objects)
          },
          fetchBlobsUpTo: (objects, maxBytes) => {
            fetches.count++
            return blobFetcher.fetchBlobsUpTo(objects, maxBytes)
          }
        }
        return read(repository, commit, counted)
      })) satisfies typeof actual.readPluginGitCommit
  }
})

const SHIM = join(__dirname, 'plugin-private-marketplace-ssh-shim.cjs')
const ENV_KEYS = ['GIT_SSH_COMMAND', 'GIT_SSH_VARIANT', 'ORCA_TEST_SSH_REPOSITORIES'] as const
const CATALOG_URL = 'ssh://git@orca.test/catalog.git'
const SOURCE = { kind: 'git' as const, url: CATALOG_URL, ref: 'main' }
const KIB = 1024
const MIB = 1024 * KIB
// Why gated: older Git has no blob fetch, so every read is a full download by design.
const BLOB_FETCH = pluginGitSupportsBlobFetch(execFileSync('git', ['version']).toString())
const savedEnv = new Map<string, string | undefined>()
let server: string

beforeEach(async () => {
  reads.length = 0
  fetches.count = 0
  for (const key of ENV_KEYS) {
    savedEnv.set(key, process.env[key])
  }
  server = join(await mkdtemp(join(tmpdir(), 'orca-alias-fetch-')), 'server')
  execFileSync('git', ['init', '--quiet', '--initial-branch=main', server])
  const node = process.execPath.replaceAll('\\', '/')
  process.env.GIT_SSH_COMMAND = `"${node}" "${SHIM.replaceAll('\\', '/')}"`
  process.env.GIT_SSH_VARIANT = 'ssh'
  process.env.ORCA_TEST_SSH_REPOSITORIES = JSON.stringify({ '/catalog.git': server })
})

afterEach(async () => {
  for (const [key, value] of savedEnv) {
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
  await rm(join(server, '..'), { recursive: true, force: true })
})

/** Commits `files` straight into the server's index, so paths sharing bytes share one blob and
 *  the work tree never holds them. */
function commitCatalog(plugins: PluginMarketplaceEntry[], files: Map<string, Buffer>): void {
  const git = (args: string[], input?: Buffer | string): string =>
    execFileSync('git', ['-C', server, ...args], input === undefined ? {} : { input }).toString()
  const blobs = new Map<Buffer, string>()
  const index = JSON.stringify({ catalogVersion: 2, name: 'Acme', owner: 'acme', plugins })
  const entries = [['orca-catalog.json', Buffer.from(index)] as const, ...files]
  const lines = entries.map(([path, bytes]) => {
    let blob = blobs.get(bytes)
    if (blob === undefined) {
      blob = git(['hash-object', '-w', '--stdin'], bytes).trim()
      blobs.set(bytes, blob)
    }
    return `100644 ${blob}\t${path}\n`
  })
  git(['update-index', '--add', '--index-info'], lines.join(''))
  git(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--no-gpg-sign', '-qm', 'catalog'])
  git(['config', 'uploadpack.allowFilter', 'true'])
}

async function fetchCatalog() {
  return fetchPluginMarketplace({ id: marketplaceSourceId(SOURCE), source: SOURCE, addedAt: 1 })
}

// Why 4 groups of 128: 512 icons of 256 KiB are 128 MiB counted per path, past the 96 MiB retained
// cap, but only 1 MiB of distinct bytes.
const GROUPS = Array.from({ length: 4 }, (_, group) => pngImageBytes(256, 256, 256 * KIB, group))
const ALIASES = 128

// Why 120 s: each test commits and clones a catalog over the SSH test server.
it.skipIf(!BLOB_FETCH)(
  'keeps declared icons that share bytes across many paths without a full download',
  async () => {
    const files = new Map<string, Buffer>()
    const plugins = GROUPS.flatMap((icon, group) =>
      Array.from({ length: ALIASES }, (_, alias) => {
        const path = `p${group}-${alias}/icon.png`
        files.set(path, icon)
        const source = { kind: 'git' as const, url: 'https://example.invalid/p.git', ref: 'main' }
        return catalogEntryFixture(`acme.p${group}-${alias}`, source, {
          icon: catalogImageFixture(path, icon)
        })
      })
    )
    commitCatalog(plugins, files)

    const fetched = await fetchCatalog()

    expect(reads).toEqual([true])
    const icons = fetched.marketplace.plugins.map((plugin) => plugin.releases?.[0]?.images?.icon)
    expect(icons.every((icon) => icon !== undefined)).toBe(true)
    expect(fetched.images).toHaveLength(GROUPS.length)
  },
  120_000
)

// Why 120 s: each test commits and clones a catalog over the SSH test server.
it.skipIf(!BLOB_FETCH)(
  'keeps discovered monorepo icons that share bytes across many paths without a full download',
  async () => {
    const files = new Map<string, Buffer>()
    const manifest = Buffer.from(JSON.stringify({ icon: 'icon.png' }))
    const plugins = GROUPS.flatMap((icon, group) =>
      Array.from({ length: ALIASES }, (_, alias) => {
        const prefix = `plugins/p${group}-${alias}`
        files.set(`${prefix}/orca-plugin.json`, manifest)
        files.set(`${prefix}/icon.png`, icon)
        return catalogEntryFixture(`acme.p${group}-${alias}`, { ...SOURCE, path: prefix })
      })
    )
    commitCatalog(plugins, files)

    const fetched = await fetchCatalog()

    // Discovered images carry no hash, so every alias path is read; each blob counts once.
    expect(reads).toEqual([true])
    const icons = fetched.marketplace.plugins.map((plugin) => plugin.releases?.[0]?.images?.icon)
    expect(icons.every((icon) => icon !== undefined)).toBe(true)
    expect(fetched.images).toHaveLength(GROUPS.length)
  },
  120_000
)

const VALID = pngImageBytes(256, 256, 16 * KIB, 7)
const WRONG = pngImageBytes(256, 256, 16 * KIB, 8)

const FAILING: { case: string; bytes: Buffer | undefined; stale: boolean }[] = [
  { case: 'a stale size', bytes: VALID, stale: true },
  { case: 'a missing path', bytes: undefined, stale: false },
  { case: 'the wrong bytes', bytes: WRONG, stale: false }
]

describe.skipIf(!BLOB_FETCH)('declarations of one icon whose first 127 paths fail', () => {
  // Why 120 s: each test commits and clones a catalog over the SSH test server.
  it.each(FAILING)(
    'reads every alias path in one round when they fail with $case',
    async ({ bytes, stale }) => {
      const files = new Map<string, Buffer>()
      const source = { kind: 'git' as const, url: 'https://example.invalid/p.git', ref: 'main' }
      const plugins = Array.from({ length: ALIASES }, (_, alias) => {
        const path = `a${alias}/icon.png`
        const valid = catalogImageFixture(path, VALID)
        const last = alias === ALIASES - 1
        const fileBytes = last ? VALID : bytes
        if (fileBytes) {
          files.set(path, fileBytes)
        }
        const icon = !last && stale ? { ...valid, width: 512, height: 512 } : valid
        return catalogEntryFixture(`acme.a${alias}`, source, { icon })
      })
      commitCatalog(plugins, files)

      const fetched = await fetchCatalog()

      expect(reads).toEqual([true])
      // One fetch for the index and one round for every alias, not one round per failing alias.
      expect(fetches.count).toBe(2)
      const icons = fetched.marketplace.plugins.map((plugin) => plugin.releases?.[0]?.images?.icon)
      expect(icons.map((icon) => icon !== undefined)).toEqual(
        Array.from({ length: ALIASES }, (_, alias) => alias === ALIASES - 1)
      )
      expect(fetched.images).toEqual([VALID])
    },
    120_000
  )
})

// Why 120 s: the control commits and fully downloads about 100 MiB over the SSH test server.
it.skipIf(!BLOB_FETCH)(
  'still falls back to a full download when distinct bytes pass the retained cap',
  async () => {
    const files = new Map<string, Buffer>()
    // Why stale hashes: rejected covers spend no budget, so 100 MiB of distinct bytes stay requested.
    const plugins = Array.from({ length: 100 }, (_, index) => {
      const path = `c${index}/cover.png`
      const cover = pngImageBytes(1600, 1000, MIB, index)
      files.set(path, cover)
      const stale = catalogImageFixture(path, pngImageBytes(1600, 1000, MIB, 1000 + index))
      const source = { kind: 'git' as const, url: 'https://example.invalid/p.git', ref: 'main' }
      return catalogEntryFixture(`acme.c${index}`, source, { cover: stale })
    })
    commitCatalog(plugins, files)

    const fetched = await fetchCatalog()

    expect(reads).toEqual([true, false])
    expect(fetched.marketplace.plugins.every((plugin) => !plugin.releases?.[0]?.images)).toBe(true)
  },
  120_000
)
