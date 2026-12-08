import { createHash } from 'node:crypto'
import { getEventListeners } from 'node:events'
import {
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rm,
  stat,
  watch,
  writeFile,
  type FileHandle
} from 'node:fs/promises'
import { createServer, type RequestListener, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import { setImmediate } from 'node:timers/promises'
import { gunzipSync, gzipSync, zstdCompressSync } from 'node:zlib'
import { create as createTar, Header, Pax } from 'tar'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  cleanupStaleOrcadStagingDirs,
  downloadAndExtractOrcadRelease
} from './orcad-release-archive'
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
const manifest = 'orca-server-sha256sums.txt'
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
  it.each(['x64', 'arm64'] as const)(
    'extracts the %s Node bundle with PAX names and executable modes intact',
    async (arch) => {
      const fixture = await stageFixture(await buildSampleTarball(arch), arch)
      const extracted = await fixture.stage()
      expect(extracted).toMatchObject({
        appVersion: '1.4.300',
        fullVersion: '0.1.0+abcdef123456',
        nodeVersion: '22.14.0',
        nodeSha256: digest
      })
      expect(extracted.runtime).toBe('node')
      if (extracted.runtime !== 'node') {
        throw new Error('expected node release')
      }
      expect(await readFile(join(extracted.orcadDir, 'p'.repeat(120)), 'utf8')).toBe('pax')
      expect(await readFile(extracted.bundledNodeExecutablePath, 'utf8')).toBe('hello')
      expect((await stat(extracted.bundledNodeExecutablePath)).mode & 0o111).toBe(0o111)
      expect((await stat(extracted.stagingDir)).mode & 0o777).toBe(0o700)
      expect(await readdir(extracted.stagingDir)).toEqual(['extracted'])
    }
  )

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

  it('refuses release metadata for a different app version or architecture', async () => {
    const bytes = await buildSampleTarball('x64')
    const wrongVersion = await stageFixture(bytes)
    await expect(wrongVersion.stage({ version: '1.4.301' })).rejects.toThrow(
      /does not match requested release/
    )
    expect(await readdir(wrongVersion.remoteRoot)).toEqual([])

    const wrongArch = await stageFixture(bytes, 'arm64')
    await expect(wrongArch.stage()).rejects.toThrow(/incompatible target/)
    expect(await readdir(wrongArch.remoteRoot)).toEqual([])
  })

  it.each([
    [
      'incomplete standalone-bun',
      'runtime standalone-bun',
      /missing executable orcad\/orcad|ENOENT/
    ],
    ['malformed VERSION', 'unexpected line', /invalid VERSION/]
  ] as const)('validates %s before offering a candidate', async (_label, runtimeLine, error) => {
    const fixture = await stageFixture(await buildSampleTarball('x64', { runtimeLine }))
    await expect(fixture.stage()).rejects.toThrow(error)
    expect(await readdir(fixture.remoteRoot)).toEqual([])
  })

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

  it.each(['gzip', 'tar trailer', 'post-trailer data'] as const)(
    'rejects verified bytes with invalid %s',
    async (corruption) => {
      let bytes = await buildSampleTarball('x64')
      if (corruption === 'gzip') {
        bytes = bytes.subarray(0, -8)
      } else {
        const tar = gunzipSync(bytes)
        bytes = gzipSync(
          corruption === 'tar trailer' ? tar.subarray(0, -512) : Buffer.concat([tar, tar])
        )
      }
      const fixture = await stageFixture(bytes)
      await expect(fixture.stage()).rejects.toThrow(
        /unexpected end|truncated tar|after the last tar/
      )
      expect(await readdir(fixture.remoteRoot)).toEqual([])
    }
  )

  it.each(['release.tar', 'large.bin'])(
    'joins archive work and removes partial scratch when stopped during %s',
    async (filename) => {
      const fixture = await stageFixture(
        await buildSampleTarball('x64', { payload: Buffer.alloc(32 * 1024 * 1024) })
      )
      const host = new AbortController()
      const stop = new Error('Host stopped during archive work.')
      const observer = new AbortController()
      const events = watch(fixture.remoteRoot, { recursive: true, signal: observer.signal })
      const observed = (async () => {
        for await (const event of events) {
          if (event.filename?.split(/[\\/]/u).at(-1) === filename) {
            host.abort(stop)
            return
          }
        }
      })()
      const staging = fixture.stage({ signal: host.signal })
      try {
        await expect(staging).rejects.toBe(stop)
        await observed
        expect(await readdir(fixture.remoteRoot)).toEqual([])
        expect((await fixture.stage()).appVersion).toBe('1.4.300')
      } finally {
        observer.abort()
        await observed.catch(() => undefined)
      }
    },
    15_000
  )

  it('sweeps interrupted staging without removing installed slots', async () => {
    const userDataPath = await makeTempDir()
    const remoteRoot = join(userDataPath, '.orca-remote')
    await mkdir(join(remoteRoot, '.staging-orphan-old'), { recursive: true })
    await mkdir(join(remoteRoot, 'orcad-0.1.0+abcdef123456'))
    await cleanupStaleOrcadStagingDirs(userDataPath)
    expect(await readdir(remoteRoot)).toEqual(['orcad-0.1.0+abcdef123456'])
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

  it.each(['release-assets.githubusercontent.com', 'objects.githubusercontent.com'])(
    'follows a release asset redirect to %s',
    async (host) => {
      const finalUrl = `https://${host}/asset`
      const { response, finalUrl: resolved } = await fetchWithVerifiedRedirects(
        `${publishedReleaseUrl}/download/v1.4.300/${asset}`,
        {
          fetcher: async (input) =>
            String(input) === finalUrl
              ? new Response('archive')
              : new Response(null, { status: 302, headers: { location: finalUrl } })
        }
      )
      expect(resolved).toBe(finalUrl)
      expect(await response.text()).toBe('archive')
    }
  )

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

  it('selects the latest tag only from the configured release page', async () => {
    await expect(
      resolveOrcadReleaseTarget({
        arch: 'x64',
        fetcher: async (url) =>
          String(url) === `${publishedReleaseUrl}/latest`
            ? new Response(null, {
                status: 302,
                headers: { location: 'https://github.com/other/repo/releases/tag/v1.4.300' }
              })
            : new Response()
      })
    ).rejects.toThrow(/did not name a tag/)
  })

  it.each([
    { headers: { location: 'http://example.com/downgrade' }, error: /HTTPS/ },
    { headers: undefined, error: /without Location/ }
  ])('cancels a rejected redirect response body', async ({ headers, error }) => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1]))
      },
      cancel() {
        cancelled = true
      }
    })
    let cancelled = false
    await expect(
      fetchWithVerifiedRedirects(`${publishedReleaseUrl}/latest`, {
        fetcher: async () => new Response(body, { status: 302, headers })
      })
    ).rejects.toThrow(error)
    expect(cancelled).toBe(true)
  })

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

  it('downloads the exact pinned release and keeps unpinned lookup on the stable release', async () => {
    const baseUrl = await startServer((req, res) => {
      switch (req.url ?? '') {
        case '/latest':
          res.writeHead(302, { location: '/tag/v1.4.299' }).end()
          break
        case '/tag/v1.4.299':
          res.end()
          break
        case `/download/v1.4.299/${manifest}`:
          res.end(`${'c'.repeat(64)}  ${asset}\n`)
          break
        case `/download/v1.4.300-rc.1/${manifest}`:
          res.writeHead(302, { location: '/checksums' }).end()
          break
        case '/checksums':
          res.end(`${'d'.repeat(64)}  orca-server-linux-arm64.tar.gz\n${digest}  ${asset}\n`)
          break
        case `/download/v1.4.300-rc.1/${asset}`:
          res.end('hello')
          break
        default:
          res.writeHead(404).end()
      }
    })
    const options = { arch: 'x64' as const, baseUrlOverride: baseUrl }
    const pinned = await resolveOrcadReleaseTarget({ ...options, targetTag: 'v1.4.300-rc.1' })
    expect(pinned).toEqual({
      available: true,
      release: {
        tag: 'v1.4.300-rc.1',
        version: '1.4.300-rc.1',
        assetName: asset,
        tarballUrl: `${baseUrl}/download/v1.4.300-rc.1/${asset}`,
        expectedSha256: digest
      }
    })
    if (!pinned.available) {
      throw new Error('Pinned release was unavailable')
    }
    const archivePath = join(await makeTempDir(), asset)
    const { response } = await fetchWithVerifiedRedirects(pinned.release.tarballUrl, {
      fixtureOrigin: baseUrl,
      headersTimeoutOnly: true
    })
    expect(await streamAndHashDownload(response, archivePath)).toBe(pinned.release.expectedSha256)
    expect(await readFile(archivePath, 'utf8')).toBe('hello')

    await expect(
      resolveOrcadReleaseTarget({ ...options, arch: 'arm64', targetTag: 'v1.4.300-rc.1' })
    ).resolves.toMatchObject({
      available: true,
      release: { assetName: 'orca-server-linux-arm64.tar.gz', expectedSha256: 'd'.repeat(64) }
    })

    await expect(resolveOrcadReleaseTarget(options)).resolves.toMatchObject({
      available: true,
      release: { tag: 'v1.4.299', expectedSha256: 'c'.repeat(64) }
    })
    await expect(resolveOrcadReleaseTarget({ ...options, targetTag: 'v1.4.301' })).resolves.toEqual(
      { available: false, reason: 'not-published' }
    )
    await expect(resolveOrcadReleaseTarget({ ...options, targetTag: '../evil' })).rejects.toThrow(
      /Invalid release tag/
    )
  })

  it.each(['latest headers', 'checksum body'])(
    'closes HTTP when the host stops during %s',
    async (phase) => {
      const blocked = Promise.withResolvers<void>()
      const closed = Promise.withResolvers<void>()
      const baseUrl = await startServer((_req, res) => {
        res.once('close', closed.resolve)
        if (phase === 'checksum body') {
          res.writeHead(200).write(`${digest}  `)
        }
        blocked.resolve()
      })
      const host = new AbortController()
      const resolution = resolveOrcadReleaseTarget({
        arch: 'x64',
        baseUrlOverride: baseUrl,
        targetTag: phase === 'checksum body' ? 'v1.4.300' : undefined,
        signal: host.signal
      })
      const failure = expect(resolution).rejects.toThrow(/host stopped/i)
      await blocked.promise
      host.abort(new Error('Host stopped'))
      await failure
      await closed.promise
    }
  )

  it('applies the request timeout when a host signal stays live', async () => {
    const baseUrl = await startServer(() => undefined)
    await expect(
      fetchWithVerifiedRedirects(`${baseUrl}/manifest`, {
        fixtureOrigin: baseUrl,
        signal: new AbortController().signal,
        timeoutMs: 75
      })
    ).rejects.toMatchObject({ name: 'TimeoutError' })
  })
})

describe('orcad release stream', () => {
  it('leaves the destination alone when the host has already stopped', async () => {
    const path = join(await makeTempDir(), asset)
    await writeFile(path, 'existing bytes')
    const reason = new Error('Host stopped')
    const response = new Response('hello')
    await expect(
      streamAndHashDownload(response, path, { signal: AbortSignal.abort(reason) })
    ).rejects.toBe(reason)
    expect(response.bodyUsed).toBe(true)
    expect(await readFile(path, 'utf8')).toBe('existing bytes')
  })

  it('finishes a slow transfer that keeps making progress', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const chunks = ['he', 'll', 'o']
    const timers: ReturnType<typeof setTimeout>[] = []
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        chunks.forEach((chunk, index) => {
          timers.push(
            setTimeout(
              () => {
                controller.enqueue(new TextEncoder().encode(chunk))
                if (index === chunks.length - 1) {
                  controller.close()
                }
              },
              50 * (index + 1)
            )
          )
        })
      },
      cancel() {
        timers.forEach((timer) => clearTimeout(timer))
      }
    })
    const sink = new Writable({
      write(_chunk, _encoding, callback) {
        callback()
      }
    })
    const response = new Response(body, { headers: { 'content-length': '5' } })
    const progress: number[] = []
    const download = streamAndHashDownload(response, 'unused', {
      fileStream: sink,
      inactivityTimeoutMs: 80,
      onProgress: (percent) => progress.push(percent)
    })
    const completion = expect(download).resolves.toBe(digest)
    await vi.advanceTimersByTimeAsync(150)
    await completion
    expect(progress).toEqual([40, 80, 100])
  })

  it('stops a blocked HTTP read on host cancellation and can retry the same scratch path', async () => {
    const closed = Promise.withResolvers<void>()
    const baseUrl = await startServer((req, res) => {
      if (req.url === '/blocked') {
        res.once('close', closed.resolve)
        res.writeHead(200, { 'content-length': 5 }).write('h')
      } else {
        res.end('hello')
      }
    })
    const host = new AbortController()
    const path = join(await makeTempDir(), asset)
    const { response } = await fetchWithVerifiedRedirects(`${baseUrl}/blocked`, {
      fixtureOrigin: baseUrl,
      headersTimeoutOnly: true,
      signal: host.signal
    })
    const progress = Promise.withResolvers<void>()
    const download = streamAndHashDownload(response, path, {
      signal: host.signal,
      onProgress: () => progress.resolve()
    })
    const failure = expect(download).rejects.toThrow('Host stopped')
    await progress.promise
    host.abort(new Error('Host stopped'))
    await failure
    await closed.promise
    const retry = await fetchWithVerifiedRedirects(`${baseUrl}/retry`, { fixtureOrigin: baseUrl })
    expect(await streamAndHashDownload(retry.response, path)).toBe(digest)
    expect(await readFile(path, 'utf8')).toBe('hello')
  })

  it('joins a blocked output close when the host aborts', async () => {
    const writing = Promise.withResolvers<void>()
    const closing = Promise.withResolvers<void>()
    const releaseClose = Promise.withResolvers<void>()
    const sink = new Writable({
      highWaterMark: 1,
      write() {
        writing.resolve()
      },
      destroy(error, callback) {
        closing.resolve()
        void releaseClose.promise.then(() => callback(error))
      }
    })
    const host = new AbortController()
    const downloadController = new AbortController()
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1]))
      },
      cancel() {
        inputClosed = true
      }
    })
    let inputClosed = false
    const reason = new Error('Host stopped')
    const result = streamAndHashDownload(new Response(body), 'unused', {
      fileStream: sink,
      signal: host.signal,
      downloadController
    }).catch((error: unknown) => error)
    await writing.promise
    host.abort(reason)
    await closing.promise
    const early = await Promise.race([result, setImmediate('closing')])
    releaseClose.resolve()
    expect(await result).toBe(reason)
    expect(early).toBe('closing')
    expect(inputClosed).toBe(true)
    expect(sink.closed).toBe(true)
    expect(sink.listenerCount('error')).toBe(0)
    expect(sink.listenerCount('drain')).toBe(0)
    expect(getEventListeners(host.signal, 'abort')).toHaveLength(0)
  })

  it('cancels a non-signal-aware response when input stalls or a write fails', async () => {
    for (const failure of ['stall', 'write'] as const) {
      let cancelled = false
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          if (failure === 'write') {
            controller.enqueue(new Uint8Array([1]))
          }
        },
        cancel() {
          cancelled = true
        }
      })
      const sink = new Writable({
        write(_chunk, _encoding, callback) {
          queueMicrotask(() => callback(new Error('EIO: disk write failed')))
        }
      })
      await expect(
        streamAndHashDownload(new Response(body), 'unused', {
          fileStream: sink,
          inactivityTimeoutMs: 75
        })
      ).rejects.toThrow(failure === 'stall' ? /stalled/ : /EIO/)
      expect(cancelled).toBe(true)
      expect(sink.closed).toBe(true)
      expect(sink.listenerCount('error')).toBe(0)
    }
  })

  it('aborts a stalled write even when the host signal stays live', async () => {
    const sink = new Writable({
      highWaterMark: 1,
      write() {}
    })
    await expect(
      streamAndHashDownload(new Response('hello'), 'unused', {
        fileStream: sink,
        inactivityTimeoutMs: 75,
        signal: new AbortController().signal
      })
    ).rejects.toThrow(/stalled/)
    expect(sink.closed).toBe(true)
    expect(sink.listenerCount('drain')).toBe(0)
  })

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
