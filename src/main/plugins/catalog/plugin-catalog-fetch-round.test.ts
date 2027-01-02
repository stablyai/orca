import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PLUGIN_CATALOG_FILENAME,
  PLUGIN_CATALOG_VERSION
} from '#shared/plugins/catalog/plugin-catalog'
import { resolveCatalogBloblessFetch } from './plugin-catalog-fetch-round'
import { catalogReads, catalogsWithoutSingleImages } from './plugin-catalog-read-state'
import { fetchPluginMarketplace } from './plugin-marketplace-fetch'
import type { PluginMarketplaceRegisteredSource } from './plugin-marketplace-store'

const HTTPS_CATALOG_URL = 'https://github.com/stablyai/orca-community-plugins.git'
const HEAVY_ASSET_BYTES = 512 * 1024

const SHIM_SCRIPT = [
  "const { spawn } = require('node:child_process')",
  "const fs = require('node:fs')",
  "const [statsFile, command] = [process.argv[2], process.argv.at(-1) ?? '']",
  "const match = /^git-upload-pack '([^']+)'$/.exec(command)",
  "const repositories = JSON.parse(process.env.ORCA_TEST_SSH_REPOSITORIES ?? '{}')",
  'const repository = match ? repositories[match[1]] : undefined',
  'if (!repository) {',
  '  process.stderr.write(`unknown test SSH repository: ${command}\\n`)',
  '  process.exit(1)',
  '}',
  "fs.appendFileSync(statsFile, JSON.stringify({ event: 'connect' }) + '\\n')",
  "const child = spawn('git', ['upload-pack', repository], { stdio: ['pipe', 'pipe', 'inherit'] })",
  'let bytes = 0',
  'let sawBlobNoneFilter = false',
  "process.stdin.on('data', (chunk) => {",
  "  if (!sawBlobNoneFilter && chunk.toString('utf8').includes('filter blob:none')) {",
  '    sawBlobNoneFilter = true',
  "    fs.appendFileSync(statsFile, JSON.stringify({ event: 'filter', filter: 'blob:none' }) + '\\n')",
  '  }',
  '})',
  "child.stdin.on('error', () => {})",
  'process.stdin.pipe(child.stdin)',
  "child.stdout.on('data', (chunk) => {",
  '  bytes += chunk.length',
  '})',
  'child.stdout.pipe(process.stdout)',
  "child.on('close', (code) => {",
  "  fs.appendFileSync(statsFile, JSON.stringify({ event: 'close', bytes, sawBlobNoneFilter }) + '\\n')",
  '  process.stdin.destroy()',
  '  process.exitCode = code ?? 1',
  '})'
].join('\n')

function makeIncompressibleBytes(size: number): Buffer {
  const bytes = Buffer.alloc(size)
  let state = 0x12345678
  for (let i = 0; i < size; i += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    bytes[i] = state >>> 24
  }
  return bytes
}

function makePngBytes(width: number, height: number): Buffer {
  const bytes = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0)
  bytes.writeUInt32BE(13, 8)
  bytes.write('IHDR', 12, 'ascii')
  bytes.writeUInt32BE(width, 16)
  bytes.writeUInt32BE(height, 20)
  return bytes
}

function catalogSource(url = HTTPS_CATALOG_URL): PluginMarketplaceRegisteredSource {
  return {
    id: 'community-test',
    source: { kind: 'git', url, ref: 'main' },
    addedAt: 1
  }
}

type SshEvent =
  | { event: 'connect' }
  | { event: 'filter'; filter: string }
  | { event: 'close'; bytes: number; sawBlobNoneFilter: boolean }

describe('catalog blobless fetch over SSH insteadOf rewrites', () => {
  let root: string
  let server: string
  let statsFile: string
  let shimPath: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-catalog-blobless-ssh-'))
    server = join(root, 'server')
    statsFile = join(root, 'ssh-stats.jsonl')
    shimPath = join(root, 'ssh-shim.cjs')
    const emptyGitConfig = join(root, 'empty.gitconfig')
    await writeFile(emptyGitConfig, '')
    await writeFile(shimPath, SHIM_SCRIPT)

    const identity = ['user.name=t', 'user.email=t@t', 'commit.gpgsign=false', 'tag.gpgsign=false']
    const git = (...args: string[]): string =>
      execFileSync('git', ['-C', server, ...identity.flatMap((c) => ['-c', c]), ...args], {
        encoding: 'utf8'
      }).trim()

    execFileSync('git', ['init', '--quiet', '--initial-branch=main', server])
    await mkdir(join(server, 'assets'), { recursive: true })
    const icon = makePngBytes(128, 128)
    await writeFile(join(server, 'assets/icon.png'), icon)
    await writeFile(join(server, 'assets/heavy.bin'), makeIncompressibleBytes(HEAVY_ASSET_BYTES))
    await writeFile(
      join(server, PLUGIN_CATALOG_FILENAME),
      JSON.stringify({
        catalogVersion: PLUGIN_CATALOG_VERSION,
        name: 'Community Test',
        owner: 'stablyai',
        plugins: [
          {
            id: 'acme.demo',
            source: { kind: 'git', url: 'https://github.com/acme/demo.git', ref: 'main' },
            description: 'Demo plugin',
            categories: ['themes'],
            releases: [
              {
                version: '1.0.0',
                commit: 'a'.repeat(40),
                contentHash: 'b'.repeat(64),
                execution: 'data',
                minimumOrca: '1.0.0',
                images: {
                  icon: {
                    path: 'assets/icon.png',
                    sha256: createHash('sha256').update(icon).digest('hex'),
                    width: 128,
                    height: 128,
                    alt: 'Demo icon'
                  }
                }
              }
            ]
          }
        ]
      })
    )
    git('add', '.')
    git('commit', '-qm', 'initial catalog')
    git('config', 'uploadpack.allowFilter', 'true')

    const node = process.execPath.replaceAll('\\', '/')
    vi.stubEnv('GIT_CONFIG_GLOBAL', emptyGitConfig)
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
    vi.stubEnv(
      'GIT_SSH_COMMAND',
      `"${node}" "${shimPath.replaceAll('\\', '/')}" "${statsFile.replaceAll('\\', '/')}"`
    )
    vi.stubEnv('GIT_SSH_VARIANT', 'ssh')
    vi.stubEnv(
      'ORCA_TEST_SSH_REPOSITORIES',
      JSON.stringify({
        'stablyai/orca-community-plugins.git': server,
        '/stablyai/orca-community-plugins.git': server
      })
    )
  })

  afterEach(async () => {
    catalogReads.clear()
    catalogsWithoutSingleImages.clear()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    await rm(root, { recursive: true, force: true })
  })

  function stubInsteadOf(replacement: string, prefix = 'https://github.com/'): void {
    vi.stubEnv('GIT_CONFIG_COUNT', '1')
    vi.stubEnv('GIT_CONFIG_KEY_0', `url.${replacement}.insteadOf`)
    vi.stubEnv('GIT_CONFIG_VALUE_0', prefix)
  }

  async function readSshEvents(): Promise<SshEvent[]> {
    const raw = await readFile(statsFile, 'utf8')
    return raw
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line): SshEvent => {
        const parsed: unknown = JSON.parse(line)
        if (typeof parsed !== 'object' || parsed === null || !('event' in parsed)) {
          throw new Error(`unexpected SSH stats line: ${line}`)
        }
        if (parsed.event === 'connect') {
          return { event: 'connect' }
        }
        if (parsed.event === 'filter' && 'filter' in parsed && typeof parsed.filter === 'string') {
          return { event: 'filter', filter: parsed.filter }
        }
        if (
          parsed.event === 'close' &&
          'bytes' in parsed &&
          'sawBlobNoneFilter' in parsed &&
          typeof parsed.bytes === 'number' &&
          typeof parsed.sawBlobNoneFilter === 'boolean'
        ) {
          return {
            event: 'close',
            bytes: parsed.bytes,
            sawBlobNoneFilter: parsed.sawBlobNoneFilter
          }
        }
        throw new Error(`unexpected SSH stats line: ${line}`)
      })
  }

  it.each([
    ['SCP-style GitHub SSH', 'git@github.com:'],
    ['custom SSH host alias', 'git@work-gh:'],
    ['explicit ssh:// URL', 'ssh://git@orca.test/']
  ])('fetches catalog blobless when HTTPS rewrites to %s', async (_label, replacement) => {
    stubInsteadOf(replacement)

    expect(await resolveCatalogBloblessFetch(HTTPS_CATALOG_URL)).toEqual({
      allowed: true,
      protocol: 'ssh'
    })

    const result = await fetchPluginMarketplace(catalogSource())
    const events = await readSshEvents()
    const closes = events.filter((entry) => entry.event === 'close')
    const totalBytes = closes.reduce((sum, entry) => sum + entry.bytes, 0)

    expect(result.marketplace.plugins.map((plugin) => plugin.id)).toEqual(['acme.demo'])
    expect(catalogReads.get(HTTPS_CATALOG_URL)?.blobless).toBe(true)
    expect(events.some((entry) => entry.event === 'filter' && entry.filter === 'blob:none')).toBe(
      true
    )
    expect(totalBytes).toBeLessThan(64 * 1024)
  })

  it('reports explicit reasons for unsupported/unsafe resolved transports and keeps them blocked', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

    stubInsteadOf('file:///tmp/mirror/')
    expect(await resolveCatalogBloblessFetch(HTTPS_CATALOG_URL)).toEqual({
      allowed: false,
      reason: 'resolved URL uses unsupported transport "file://"'
    })

    stubInsteadOf('ext::sh -c true ')
    expect(await resolveCatalogBloblessFetch(HTTPS_CATALOG_URL)).toEqual({
      allowed: false,
      reason: 'resolved URL uses unsupported remote helper "ext::"'
    })

    stubInsteadOf(`${server}/`)
    expect(await resolveCatalogBloblessFetch(HTTPS_CATALOG_URL)).toEqual({
      allowed: false,
      reason: 'resolved URL points to a local path'
    })

    stubInsteadOf('git@github.com:')
    vi.stubEnv('GIT_ALLOW_PROTOCOL', 'https')
    expect(await resolveCatalogBloblessFetch(HTTPS_CATALOG_URL)).toEqual({
      allowed: false,
      reason: 'resolved protocol "ssh" is disallowed by GIT_ALLOW_PROTOCOL'
    })

    // Fetching an unsafe file:// rewrite logs the skip reason and is still rejected by Git transport policy.
    vi.unstubAllEnvs()
    vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'empty.gitconfig'))
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
    stubInsteadOf(`file://${server.replaceAll('\\', '/')}/`)
    await expect(fetchPluginMarketplace(catalogSource())).rejects.toThrow()
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(
        `skipping blobless catalog fetch for ${HTTPS_CATALOG_URL}: resolved URL uses unsupported transport "file://"`
      )
    )
  })

  it('falls back cleanly to a full shallow clone with diagnostics when SSH server refuses --filter=blob:none', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    execFileSync('git', ['-C', server, 'config', 'uploadpackfilter.blob:none.allow', 'false'])
    stubInsteadOf('git@github.com:')

    const result = await fetchPluginMarketplace(catalogSource())
    const events = await readSshEvents()
    const connects = events.filter((entry) => entry.event === 'connect')
    const fullClose = events
      .filter((entry) => entry.event === 'close')
      .find((entry) => !entry.sawBlobNoneFilter)

    expect(result.marketplace.plugins.map((plugin) => plugin.id)).toEqual(['acme.demo'])
    expect(catalogReads.get(HTTPS_CATALOG_URL)?.blobless).toBe(false)
    expect(connects).toHaveLength(2)
    expect(events.some((entry) => entry.event === 'filter' && entry.filter === 'blob:none')).toBe(
      true
    )
    expect(fullClose?.bytes).toBeGreaterThan(HEAVY_ASSET_BYTES)
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(`falling back to full Git download for ${HTTPS_CATALOG_URL}:`)
    )
  })
})
