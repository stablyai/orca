import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { GitCommandTimeoutError } from '../../../shared/git/commands/git-command-timeout'
import { encodeRgbaPng } from '../../browser/extensions/actions/browser-extension-action-icon'
import * as repository from '../installation/plugin-git-repository'
import { PluginImageCache, sha256Hex } from '../media/plugin-image-cache'
import { CATALOG_FETCH_ROUND_MAX_OBJECTS } from './plugin-catalog-fetch-round'
import { catalogReads } from './plugin-catalog-read-state'
import { PluginMarketplaceService } from './plugin-marketplace-service'

function coverRef(path: string, sha256: string) {
  return { path, alt: path, sha256, width: 800, height: 500 }
}

function listedPlugin(id: string, cover: ReturnType<typeof coverRef>) {
  return {
    id,
    source: { kind: 'git', url: `https://git.example.com/acme/${id}.git`, ref: 'main' },
    releases: [
      {
        version: '1.0.0',
        commit: 'a'.repeat(40),
        contentHash: 'b'.repeat(64),
        execution: 'data',
        minimumOrca: '1.0.0',
        images: { cover }
      }
    ]
  }
}

it('saves the catalog when a later image fetch times out, keeping verified and unread covers and dropping rejected ones', async () => {
  const rootDir = await mkdtemp(join(tmpdir(), 'orca-catalog-timeout-'))
  const repoDir = join(rootDir, 'repo')
  const pluginsDataDir = join(rootDir, 'data')
  const imageCache = new PluginImageCache(join(pluginsDataDir, 'image-cache'))
  const url = 'https://git.example.com/acme/catalog.git'
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', repoDir, ...args], { encoding: 'utf8' }).trim()
  const coverBytes = encodeRgbaPng(800, 500, [])
  const verified = coverRef('verified.png', sha256Hex(coverBytes))
  // Rejected covers fill the first fetch round, so the round holding the unread cover times out.
  const rejected = Array.from({ length: CATALOG_FETCH_ROUND_MAX_OBJECTS - 1 }, (_, i) =>
    coverRef(`rejected-${i}.png`, i.toString(16).padStart(64, 'e'))
  )
  const unread = coverRef('unread.png', 'f'.repeat(64))
  const catalog = {
    catalogVersion: 2,
    name: 'Acme',
    owner: 'acme',
    plugins: [
      listedPlugin('acme.cover', verified),
      ...rejected.map((cover, i) => listedPlugin(`acme.r${String(i).padStart(2, '0')}`, cover)),
      listedPlugin('acme.unread', unread)
    ]
  }
  try {
    await mkdir(repoDir, { recursive: true })
    await writeFile(join(repoDir, 'orca-catalog.json'), JSON.stringify(catalog))
    await writeFile(join(repoDir, verified.path), coverBytes)
    await writeFile(join(repoDir, unread.path), 'unread')
    await Promise.all(rejected.map((cover) => writeFile(join(repoDir, cover.path), cover.path)))
    git('-c', 'init.defaultObjectFormat=sha1', 'init', '--quiet')
    git('add', '.')
    git('-c', 'user.name=test', '-c', 'user.email=test', 'commit', '-q', '-m', 'catalog')
    const commit = git('rev-parse', 'HEAD')
    const unreadBlob = git('rev-parse', `HEAD:${unread.path}`)
    vi.spyOn(repository, 'readPluginGitCommit').mockImplementation(async (_input, read) => ({
      commit,
      value: await read(repoDir, commit, {
        async fetchObjects(objects) {
          if (objects.includes(unreadBlob)) {
            throw new GitCommandTimeoutError(120_000)
          }
          return 0
        },
        fetchBlobsUpTo: vi.fn()
      })
    }))

    await new PluginMarketplaceService({ pluginsDataDir, imageCache }).addSource({
      kind: 'git',
      url,
      ref: 'main'
    })
    const listed = await new PluginMarketplaceService({ pluginsDataDir, imageCache }).listPlugins()
    const imagesOf = (id: string) =>
      listed.find((plugin) => plugin.pluginKey === id)?.release?.images

    expect(imagesOf('acme.cover')).toEqual({ cover: verified })
    expect(await imageCache.has(verified.sha256)).toBe(true)
    expect(imagesOf('acme.r00')).toBeUndefined()
    expect(imagesOf('acme.unread')).toEqual({ cover: unread })
  } finally {
    vi.restoreAllMocks()
    catalogReads.delete(url)
    await rm(rootDir, { recursive: true, force: true })
  }
})
