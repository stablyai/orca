import { createHash } from 'node:crypto'
import {
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
  type FileHandle
} from 'node:fs/promises'
import { createServer, type RequestListener, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync, gzipSync, zstdCompressSync } from 'node:zlib'
import { create as createTar, Header, Pax } from 'tar'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { downloadAndExtractOrcadRelease } from './orcad-release-archive'
import {
  fetchWithVerifiedRedirects,
  ORCAD_UPDATE_RELEASE_BASE_URL_TEST_ENV,
  parseOrcadSha256Sums,
  resolveOrcadReleaseBaseUrl,
  resolveOrcadReleaseTarget
} from './orcad-release-source'
import { streamAndHashDownload } from './orcad-release-stream'

const digest = '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824'
const asset = 'orca-server-linux-x64.tar.gz'
const publishedReleaseUrl = 'https://github.com/stablyai/orca/releases'
const servers: Server[] = []
const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-release-'))
  tempDirs.push(dir)
  return dir
}

async function startServer(handler: RequestListener): Promise<string> {
  vi.stubEnv('ORCA_E2E_USER_DATA_DIR', await makeTempDir())
  const server = createServer(handler)
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Failed to bind release fixture server')
  }
  return `http://127.0.0.1:${address.port}`
}

async function buildSampleTarball(
  arch: 'x64' | 'arm64',
  options: { runtimeLine?: string; payload?: Buffer } = {}
): Promise<Buffer> {
  const dir = await makeTempDir()
  const topName = `orca-server-1.4.300-linux-${arch}`
  const topDir = join(dir, topName)
  const nodeDir = join(topDir, 'runtimes', `node-${digest}`, 'bin')
  await mkdir(join(topDir, 'orcad'), { recursive: true })
  await mkdir(nodeDir, { recursive: true })
  await writeFile(
    join(topDir, 'VERSION'),
    `orca 1.4.300\norcad 0.1.0+abcdef123456\n${options.runtimeLine ?? 'node 22.14.0'}\ntarget linux-${arch}-glibc\n`
  )
  await writeFile(join(topDir, 'orcad', '.version'), '0.1.0+abcdef123456\n')
  await writeFile(join(topDir, 'orcad', '.runtime-node'), `${digest}\n`)
  await writeFile(join(nodeDir, 'node'), 'hello', { mode: 0o755 })
  // The name cannot fit in a ustar header's name field.
  await writeFile(join(topDir, 'orcad', 'p'.repeat(120)), 'pax')
  if (options.payload) {
    await writeFile(join(topDir, 'orcad', 'large.bin'), options.payload)
  }
  const archive = join(dir, 'package.tar.gz')
  await createTar({ file: archive, cwd: dir, gzip: true, portable: true }, [topName])
  return readFile(archive)
}

async function stageFixture(bytes: Buffer, arch: 'x64' | 'arm64' = 'x64') {
  const userDataPath = await makeTempDir()
  const remoteRoot = join(userDataPath, '.orca-remote')
  await mkdir(remoteRoot)
  const baseUrlOverride = await startServer((_req, res) => res.end(bytes))
  const assetName = `orca-server-linux-${arch}.tar.gz`
  const release = {
    version: '1.4.300',
    tag: 'v1.4.300',
    assetName,
    tarballUrl: `${baseUrlOverride}/${assetName}`,
    expectedSha256: createHash('sha256').update(bytes).digest('hex')
  }
  return {
    remoteRoot,
    stage: (options: { sha256?: string; version?: string; signal?: AbortSignal } = {}) =>
      downloadAndExtractOrcadRelease({
        userDataPath,
        baseUrlOverride,
        release: {
          ...release,
          version: options.version ?? release.version,
          expectedSha256: options.sha256 ?? release.expectedSha256
        },
        signal: options.signal
      })
  }
}

async function appendTarEntry(header: Header, pax?: Pax): Promise<Buffer> {
  const tar = gunzipSync(await buildSampleTarball('x64'))
  const block = Buffer.alloc(512)
  header.encode(block)
  const entry = pax ? Buffer.concat([pax.encode(), block]) : block
  return gzipSync(Buffer.concat([tar.subarray(0, -1024), entry, tar.subarray(-1024)]))
}

describe.skipIf(process.platform === 'win32')('orcad release archive', () => {
  it('preserves the full staged artifact when the filesystem accepts a short write', async () => {
    const payload = Buffer.alloc(1024 * 1024, 0xa5)
    const fixture = await stageFixture(await buildSampleTarball('x64', { payload }))
    const probe = await open(join(await makeTempDir(), 'probe'), 'wx')
    const prototype: {
      write(
        bytes: Uint8Array,
        offset?: number,
        length?: number,
        position?: number | null
      ): Promise<{ bytesWritten: number }>
    } = Object.getPrototypeOf(probe)
    const write = prototype.write
    await probe.close()
    const shortWrites = vi.spyOn(prototype, 'write').mockImplementation(function (
      this: FileHandle,
      bytes,
      offset = 0,
      length = bytes.byteLength - offset,
      position = null
    ) {
      const accepted = offset === 0 && bytes[0] === 0xa5 ? Math.ceil(length / 2) : length
      return write.call(this, bytes, offset, accepted, position)
    })
    try {
      const extracted = await fixture.stage()
      const path = join(extracted.orcadDir, 'large.bin')
      expect((await stat(path)).size).toBe(payload.length)
      expect((await readFile(path)).equals(payload)).toBe(true)
    } finally {
      shortWrites.mockRestore()
    }
  })

  it('refuses a bad digest before trying to read an invalid gzip archive', async () => {
    const fixture = await stageFixture(Buffer.from('invalid gzip'))
    await expect(fixture.stage({ sha256: '0'.repeat(64) })).rejects.toThrow(/SHA-256 mismatch/)
    expect(await readdir(fixture.remoteRoot)).toEqual([])
  })

  it.each([
    ['gzip', gzipSync],
    ['zstd', zstdCompressSync]
  ] as const)(
    'refuses a second %s compression layer before inspecting tar entries',
    async (_, compress) => {
      const tar = gunzipSync(await buildSampleTarball('x64'))
      const fixture = await stageFixture(gzipSync(compress(tar)))
      await expect(fixture.stage()).rejects.toThrow(/unexpected compression in release tar/i)
      expect(await readdir(fixture.remoteRoot)).toEqual([])
    }
  )

  it.each([
    ['../escaped', 'File', /unsafe release archive path/],
    ['/escaped', 'File', /unsafe release archive path/],
    ['orca-server-1.4.300-linux-x64/VERSION', 'File', /duplicate release archive path/],
    ['pkg/link', 'SymbolicLink', /non-regular entry/],
    ['pkg/link', 'Link', /non-regular entry/],
    ['pkg/fifo', 'FIFO', /non-regular entry/],
    ['pkg/sparse', 'SparseFile', /non-regular entry/]
  ] as const)('refuses archive entry %s (%s)', async (path, type, error) => {
    const header = new Header({
      path,
      size: 0,
      linkpath: type === 'Link' || type === 'SymbolicLink' ? 'pkg/target' : undefined
    })
    header.type = type
    const fixture = await stageFixture(await appendTarEntry(header))
    await expect(fixture.stage()).rejects.toThrow(error)
    expect(await readdir(fixture.remoteRoot)).toEqual([])
  })

  it('checks the resolved PAX path before extracting an entry with a safe header name', async () => {
    const pax = new Pax({ path: '../outside-staging' })
    const header = new Header({ path: 'package/allowed-name', size: 0 })
    header.type = 'File'
    const fixture = await stageFixture(await appendTarEntry(header, pax))
    await expect(fixture.stage()).rejects.toThrow(/unsafe release archive path.*outside-staging/)
    expect(await readdir(fixture.remoteRoot)).toEqual([])
  })

  it('refuses archive entries with a set-ID mode', async () => {
    const header = new Header({ path: 'pkg/elevated', mode: 0o4755, size: 0 })
    header.type = 'File'
    const fixture = await stageFixture(await appendTarEntry(header))
    await expect(fixture.stage()).rejects.toThrow(/set-user-ID or set-group-ID/)
    expect(await readdir(fixture.remoteRoot)).toEqual([])
  })

  it('extracts a verified linux-arm64 release archive and rejects wrong-arch or musl VERSION targets', async () => {
    const arm64Fixture = await stageFixture(await buildSampleTarball('arm64'), 'arm64')
    const extracted = await arm64Fixture.stage()
    expect(extracted).toMatchObject({
      runtime: 'node',
      appVersion: '1.4.300',
      fullVersion: '0.1.0+abcdef123456',
      nodeVersion: '22.14.0',
      nodeSha256: digest
    })

    const badDigestFixture = await stageFixture(await buildSampleTarball('arm64'), 'arm64')
    await expect(badDigestFixture.stage({ sha256: '0'.repeat(64) })).rejects.toThrow(
      /SHA-256 mismatch for orca-server-linux-arm64\.tar\.gz/
    )
    expect(await readdir(badDigestFixture.remoteRoot)).toEqual([])

    const x64BytesAsArm64 = await stageFixture(await buildSampleTarball('x64'), 'arm64')
    await expect(x64BytesAsArm64.stage()).rejects.toThrow(
      /orca-server-linux-arm64\.tar\.gz has incompatible target metadata/
    )
    expect(await readdir(x64BytesAsArm64.remoteRoot)).toEqual([])

    const muslDir = await makeTempDir()
    const topName = 'orca-server-1.4.300-linux-arm64'
    const topDir = join(muslDir, topName)
    await mkdir(join(topDir, 'orcad'), { recursive: true })
    await writeFile(
      join(topDir, 'VERSION'),
      'orca 1.4.300\norcad 0.1.0+abcdef123456\nnode 22.14.0\ntarget linux-arm64-musl\n'
    )
    await writeFile(join(topDir, 'orcad', '.version'), '0.1.0+abcdef123456\n')
    const muslArchive = join(muslDir, 'musl.tar.gz')
    await createTar({ file: muslArchive, cwd: muslDir, gzip: true, portable: true }, [topName])
    const muslFixture = await stageFixture(await readFile(muslArchive), 'arm64')
    await expect(muslFixture.stage()).rejects.toThrow(
      /orca-server-linux-arm64\.tar\.gz has incompatible target metadata/
    )
    expect(await readdir(muslFixture.remoteRoot)).toEqual([])
  })
})

afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    })
  }
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

describe('orcad release source', () => {
  it('requires the isolated profile even in test mode before honoring a fixture URL', async () => {
    vi.stubEnv('NODE_ENV', 'test')
    vi.stubEnv('ORCA_E2E_USER_DATA_DIR', undefined)
    vi.stubEnv(ORCAD_UPDATE_RELEASE_BASE_URL_TEST_ENV, 'http://127.0.0.1:8080/')
    expect(resolveOrcadReleaseBaseUrl().baseUrl).toBe(publishedReleaseUrl)
    expect(resolveOrcadReleaseBaseUrl('http://127.0.0.1:8081').baseUrl).toBe(publishedReleaseUrl)
    await expect(
      fetchWithVerifiedRedirects('http://127.0.0.1:8080/asset', {
        fixtureOrigin: 'http://127.0.0.1:8080',
        fetcher: async () => new Response('unexpected download')
      })
    ).rejects.toThrow(/isolated loopback fixture origin/)

    vi.stubEnv('ORCA_E2E_USER_DATA_DIR', await makeTempDir())
    expect(resolveOrcadReleaseBaseUrl()).toEqual({
      baseUrl: 'http://127.0.0.1:8080',
      fixtureOrigin: 'http://127.0.0.1:8080'
    })
    expect(() => resolveOrcadReleaseBaseUrl('https://example.com/releases')).toThrow(/loopback/)
  })

  it.each([
    'https://127.0.0.1:8443/private',
    'https://169.254.169.254/latest/meta-data/',
    'https://example.com/releases/asset',
    'https://release-assets.githubusercontent.com.example.com/asset',
    'https://github.com:8443/asset',
    'https://user@github.com/asset'
  ])('refuses the untrusted production URL %s before fetching it', async (url) => {
    const fetcher: typeof fetch = async (input) =>
      String(input) === `${publishedReleaseUrl}/latest`
        ? new Response(null, { status: 302, headers: { location: url } })
        : new Response('unexpected download')
    await expect(fetchWithVerifiedRedirects(url, { fetcher })).rejects.toThrow(/trusted GitHub/)
    await expect(
      fetchWithVerifiedRedirects(`${publishedReleaseUrl}/latest`, { fetcher })
    ).rejects.toThrow(/trusted GitHub/)
  })

  it.each(['http://127.0.0.1:8081/private', 'https://github.com/asset'])(
    'refuses fixture redirects outside the configured origin to %s',
    async (location) => {
      vi.stubEnv('ORCA_E2E_USER_DATA_DIR', await makeTempDir())
      await expect(
        fetchWithVerifiedRedirects('http://127.0.0.1:8080/asset', {
          fixtureOrigin: 'http://127.0.0.1:8080',
          fetcher: async (url) =>
            String(url) === 'http://127.0.0.1:8080/asset'
              ? new Response(null, { status: 302, headers: { location } })
              : new Response('unexpected download')
        })
      ).rejects.toThrow(/isolated loopback fixture origin/)
    }
  )

  it('parses GNU checksum records and refuses conflicting digests for the selected asset', () => {
    expect(parseOrcadSha256Sums(`${digest.toUpperCase()} *./${asset}\n`, asset)).toBe(digest)
    expect(parseOrcadSha256Sums(`${digest}  other.tar.gz\n`, asset)).toBeNull()
    expect(() =>
      parseOrcadSha256Sums(`${digest}  ${asset}\n${'b'.repeat(64)}  ${asset}\n`, asset)
    ).toThrow(/Conflicting SHA-256/)
  })

  it('cancels a checksum manifest when the streamed bytes exceed 64 KiB', async () => {
    const encoder = new TextEncoder()
    const oversized = encoder.encode(`#${' '.repeat(40 * 1024)}\n`)
    let cancelled = false
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(oversized)
        controller.enqueue(oversized)
        controller.enqueue(encoder.encode(`${digest}  ${asset}\n`))
        controller.close()
      },
      cancel() {
        cancelled = true
      }
    })
    await expect(
      resolveOrcadReleaseTarget({
        arch: 'x64',
        targetTag: 'v1.4.300',
        fetcher: async () => new Response(body)
      })
    ).rejects.toThrow(/65536 byte limit/)
    expect(cancelled).toBe(true)
  })

  it('selects only the linux-arm64 asset and digest on arm64 and refuses x64-only releases', async () => {
    const x64Digest = '1'.repeat(64)
    const arm64Digest = '2'.repeat(64)
    const bothSums = `${x64Digest}  orca-server-linux-x64.tar.gz\n${arm64Digest}  orca-server-linux-arm64.tar.gz\n`

    await expect(
      resolveOrcadReleaseTarget({
        arch: 'arm64',
        targetTag: 'v1.4.329',
        fetcher: async () => new Response(bothSums)
      })
    ).resolves.toEqual({
      available: true,
      release: {
        tag: 'v1.4.329',
        version: '1.4.329',
        assetName: 'orca-server-linux-arm64.tar.gz',
        tarballUrl: `${publishedReleaseUrl}/download/v1.4.329/orca-server-linux-arm64.tar.gz`,
        expectedSha256: arm64Digest
      }
    })

    const x64OnlySums = `${x64Digest}  orca-server-linux-x64.tar.gz\n`
    await expect(
      resolveOrcadReleaseTarget({
        arch: 'arm64',
        targetTag: 'v1.4.329',
        fetcher: async () => new Response(x64OnlySums)
      })
    ).resolves.toEqual({
      available: false,
      reason: 'asset-missing'
    })
  })
})

describe('orcad release stream', () => {
  it('refuses an oversized response without returning a digest', async () => {
    const path = join(await makeTempDir(), asset)
    await expect(
      streamAndHashDownload(
        new Response('hello', { headers: { 'content-length': '536870913' } }),
        path
      )
    ).rejects.toThrow(/exceeds maximum size/)
  })
})
