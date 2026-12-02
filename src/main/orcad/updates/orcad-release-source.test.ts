import { getEventListeners } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type RequestListener, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import { setImmediate } from 'node:timers/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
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
