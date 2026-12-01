import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer, type RequestListener, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { Writable } from 'node:stream'
import { afterEach, describe, expect, it } from 'vitest'
import {
  assertTarListingSafe,
  downloadAndExtractOrcadRelease,
  streamAndHashDownload
} from './orcad-release-archive'
import {
  assertVerifiedReleaseUrl,
  fetchWithVerifiedRedirects,
  parseOrcadSha256Sums,
  resolveOrcadReleaseTarget
} from './orcad-release-source'

const tempDirs: string[] = []
const servers: Server[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

async function startServer(handler: RequestListener): Promise<{ baseUrl: string; server: Server }> {
  const server = createServer(handler)
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Failed to bind test HTTP server')
  }
  return { baseUrl: `http://127.0.0.1:${address.port}`, server }
}

afterEach(async () => {
  while (servers.length > 0) {
    const server = servers.pop()!
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

async function buildSampleTarball(
  dir: string,
  options: { appVersion?: string; orcadVersion?: string; includeSymlink?: boolean } = {}
): Promise<{ archivePath: string; sha256: string; nodeSha256: string }> {
  const appVersion = options.appVersion ?? '1.4.300'
  const orcadVersion = options.orcadVersion ?? '0.1.0+abcdef123456'
  const topName = `orca-server-${appVersion}-linux-x64`
  const topDir = join(dir, 'src', topName)
  const nodeSha256 = 'a'.repeat(64)
  await mkdir(join(topDir, 'orcad', 'out', 'cli'), { recursive: true })
  await mkdir(join(topDir, 'runtimes', `node-${nodeSha256}`, 'bin'), { recursive: true })
  await writeFile(
    join(topDir, 'VERSION'),
    `orca ${appVersion}\norcad ${orcadVersion}\nnode 22.14.0\ntarget linux-x64-glibc\n`
  )
  await writeFile(join(topDir, 'orcad', '.version'), `${orcadVersion}\n`)
  await writeFile(join(topDir, 'orcad', '.runtime-node'), `${nodeSha256}\n`)
  await writeFile(join(topDir, 'runtimes', `node-${nodeSha256}`, 'bin', 'node'), '#!/bin/sh\n')
  if (options.includeSymlink) {
    await symlink('/etc/passwd', join(topDir, 'orcad', 'escape-link'))
  }
  const archivePath = join(dir, 'orca-server-linux-x64.tar.gz')
  const tar = await runProcess({
    program: 'tar',
    args: ['-czf', archivePath, '-C', join(dir, 'src'), topName]
  })
  if (tar.code !== 0) {
    throw new Error(`tar failed: ${tar.stderr}`)
  }
  const { readFile } = await import('node:fs/promises')
  const bytes = await readFile(archivePath)
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  return { archivePath, sha256, nodeSha256 }
}

describe('orcad-release-source', () => {
  it('enforces HTTPS on initial URLs and every redirect hop', async () => {
    expect(() => assertVerifiedReleaseUrl('http://example.com/file', false)).toThrow(/HTTPS/)
    expect(() => assertVerifiedReleaseUrl('http://127.0.0.1:8080/file', false)).toThrow(/HTTPS/)
    expect(assertVerifiedReleaseUrl('http://127.0.0.1:8080/file', true).hostname).toBe('127.0.0.1')
    expect(() => assertVerifiedReleaseUrl('http://192.0.2.1:8080/file', true)).toThrow(/HTTPS/)

    const redirectFetcher: typeof fetch = async (input) => {
      const url = String(input)
      if (url === 'https://github.com/stablyai/orca/releases/latest') {
        return new Response(null, {
          status: 302,
          headers: { location: 'http://evil.example.com/downgrade' }
        })
      }
      return new Response('ok', { status: 200 })
    }
    await expect(
      fetchWithVerifiedRedirects('https://github.com/stablyai/orca/releases/latest', {
        allowLoopbackHttp: false,
        fetcher: redirectFetcher
      })
    ).rejects.toThrow(/HTTPS/)
  })

  it('parses sha256sums unambiguously and fails closed on conflicting duplicates', () => {
    const a = 'a'.repeat(64)
    const b = 'b'.repeat(64)
    expect(
      parseOrcadSha256Sums(`${a}  ./orca-server-linux-x64.tar.gz\n`, 'orca-server-linux-x64.tar.gz')
    ).toBe(a)
    expect(parseOrcadSha256Sums(`${a}  other.tar.gz\n`, 'orca-server-linux-x64.tar.gz')).toBeNull()
    expect(() =>
      parseOrcadSha256Sums(
        `${a}  orca-server-linux-x64.tar.gz\n${b}  orca-server-linux-x64.tar.gz\n`,
        'orca-server-linux-x64.tar.gz'
      )
    ).toThrow(/Conflicting SHA-256/)
  })

  it('resolves targetTag, treats 404 checksums as not-published, and rejects unsafe tags', async () => {
    const hash = 'c'.repeat(64)
    const { baseUrl } = await startServer((req, res) => {
      if (req.url === '/download/v1.4.300/orca-server-sha256sums.txt') {
        res.writeHead(200, { 'content-type': 'text/plain' })
        res.end(`${hash}  orca-server-linux-x64.tar.gz\n`)
        return
      }
      res.writeHead(404)
      res.end()
    })

    const found = await resolveOrcadReleaseTarget({
      arch: 'x64',
      targetTag: 'v1.4.300',
      baseUrlOverride: baseUrl
    })
    expect(found).toEqual({
      available: true,
      release: {
        tag: 'v1.4.300',
        version: '1.4.300',
        assetName: 'orca-server-linux-x64.tar.gz',
        tarballUrl: `${baseUrl}/download/v1.4.300/orca-server-linux-x64.tar.gz`,
        expectedSha256: hash
      }
    })

    const missing = await resolveOrcadReleaseTarget({
      arch: 'x64',
      targetTag: 'v1.4.301',
      baseUrlOverride: baseUrl
    })
    expect(missing).toEqual({ available: false, reason: 'not-published' })

    await expect(
      resolveOrcadReleaseTarget({
        arch: 'x64',
        targetTag: '../evil',
        baseUrlOverride: baseUrl
      })
    ).rejects.toThrow(/Invalid release tag/)
  })

  it('verifies SHA-256 before extraction, extracts valid tarballs, and refuses symlinks', async () => {
    const root = await makeTempDir('orca-release-archive-')
    const userData = join(root, 'profile')
    await mkdir(userData, { recursive: true })
    const good = await buildSampleTarball(join(root, 'good'))
    const withLink = await buildSampleTarball(join(root, 'symlink'), { includeSymlink: true })
    const { readFile } = await import('node:fs/promises')
    const goodBytes = await readFile(good.archivePath)
    const linkBytes = await readFile(withLink.archivePath)

    const { baseUrl } = await startServer((req, res) => {
      if (req.url === '/download/v1.4.300/orca-server-linux-x64.tar.gz') {
        res.writeHead(200, { 'content-length': String(goodBytes.byteLength) })
        res.end(goodBytes)
        return
      }
      if (req.url === '/download/v1.4.301/orca-server-linux-x64.tar.gz') {
        res.writeHead(200, { 'content-length': String(linkBytes.byteLength) })
        res.end(linkBytes)
        return
      }
      res.writeHead(404)
      res.end()
    })

    // SHA-256 mismatch refused before extraction and staging dir removed.
    await expect(
      downloadAndExtractOrcadRelease({
        userDataPath: userData,
        baseUrlOverride: baseUrl,
        release: {
          tag: 'v1.4.300',
          version: '1.4.300',
          assetName: 'orca-server-linux-x64.tar.gz',
          tarballUrl: `${baseUrl}/download/v1.4.300/orca-server-linux-x64.tar.gz`,
          expectedSha256: '0'.repeat(64)
        }
      })
    ).rejects.toThrow(/SHA-256 mismatch/)
    expect(await readdir(join(userData, '.orca-remote'))).toEqual([])

    // Symlink archive refused before extraction.
    await expect(
      downloadAndExtractOrcadRelease({
        userDataPath: userData,
        baseUrlOverride: baseUrl,
        release: {
          tag: 'v1.4.301',
          version: '1.4.301',
          assetName: 'orca-server-linux-x64.tar.gz',
          tarballUrl: `${baseUrl}/download/v1.4.301/orca-server-linux-x64.tar.gz`,
          expectedSha256: withLink.sha256
        }
      })
    ).rejects.toThrow(/non-regular entry/)

    // Valid tarball extracts cleanly with parsed metadata.
    const extracted = await downloadAndExtractOrcadRelease({
      userDataPath: userData,
      baseUrlOverride: baseUrl,
      release: {
        tag: 'v1.4.300',
        version: '1.4.300',
        assetName: 'orca-server-linux-x64.tar.gz',
        tarballUrl: `${baseUrl}/download/v1.4.300/orca-server-linux-x64.tar.gz`,
        expectedSha256: good.sha256
      }
    })
    expect(extracted.appVersion).toBe('1.4.300')
    expect(extracted.fullVersion).toBe('0.1.0+abcdef123456')
    expect(extracted.nodeVersion).toBe('22.14.0')
    expect(extracted.nodeSha256).toBe(good.nodeSha256)
  })

  it('allows slow progressing downloads past the stall timeout, aborts stalls, sweeps stale staging dirs, and catches write stream errors', async () => {
    const root = await makeTempDir('orca-release-stream-')
    const userData = join(root, 'profile')
    await mkdir(join(userData, '.orca-remote', '.staging-orphan-old'), { recursive: true })
    await writeFile(join(userData, '.orca-remote', '.staging-orphan-old', 'partial.bin'), 'junk')
    const good = await buildSampleTarball(join(root, 'good'))
    const { readFile } = await import('node:fs/promises')
    const goodBytes = await readFile(good.archivePath)

    const { baseUrl } = await startServer((req, res) => {
      if (req.url === '/download/v1.4.300/orca-server-linux-x64.tar.gz') {
        res.writeHead(200, { 'content-length': String(goodBytes.byteLength) })
        const chunkSize = Math.max(1, Math.ceil(goodBytes.byteLength / 4))
        let offset = 0
        const sendNext = (): void => {
          if (offset >= goodBytes.byteLength) {
            res.end()
            return
          }
          res.write(goodBytes.subarray(offset, offset + chunkSize))
          offset += chunkSize
          setTimeout(sendNext, 45)
        }
        sendNext()
        return
      }
      if (req.url === '/download/v1.4.302/orca-server-linux-x64.tar.gz') {
        res.writeHead(200, { 'content-length': '1024' })
        res.write(Buffer.from('partial'))
        return
      }
      res.writeHead(404)
      res.end()
    })

    // 4 chunks x 45ms = ~180ms total > 100ms inactivityTimeoutMs: succeeds because each chunk resets timer.
    const extracted = await downloadAndExtractOrcadRelease({
      userDataPath: userData,
      baseUrlOverride: baseUrl,
      inactivityTimeoutMs: 120,
      release: {
        tag: 'v1.4.300',
        version: '1.4.300',
        assetName: 'orca-server-linux-x64.tar.gz',
        tarballUrl: `${baseUrl}/download/v1.4.300/orca-server-linux-x64.tar.gz`,
        expectedSha256: good.sha256
      }
    })
    expect(extracted.appVersion).toBe('1.4.300')
    // Orphan .staging-orphan-old was swept before download started.
    const entries = await readdir(join(userData, '.orca-remote'))
    expect(entries).not.toContain('.staging-orphan-old')

    // Genuine stall aborts cleanly once inactivityTimeoutMs elapses.
    await expect(
      downloadAndExtractOrcadRelease({
        userDataPath: userData,
        baseUrlOverride: baseUrl,
        inactivityTimeoutMs: 80,
        release: {
          tag: 'v1.4.302',
          version: '1.4.302',
          assetName: 'orca-server-linux-x64.tar.gz',
          tarballUrl: `${baseUrl}/download/v1.4.302/orca-server-linux-x64.tar.gz`,
          expectedSha256: '0'.repeat(64)
        }
      })
    ).rejects.toThrow(/stalled|abort/i)

    // Async write-stream error rejects cleanly instead of crashing via uncaughtException.
    const failingStream = new Writable({
      write(_chunk, _enc, cb) {
        queueMicrotask(() =>
          cb(Object.assign(new Error('ENOSPC: no space left'), { code: 'ENOSPC' }))
        )
      }
    })
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3, 4]))
        controller.close()
      }
    })
    await expect(
      streamAndHashDownload(new Response(body), join(root, 'unused.tar.gz'), {
        fileStream: failingStream
      })
    ).rejects.toThrow(/ENOSPC/)

    // Stall timer aborts even when the writable sink stays backpressured indefinitely.
    const stalledSink = new Writable({
      highWaterMark: 1,
      write(_chunk, _enc, _cb) {
        // Intentionally never invokes callback to simulate a stalled filesystem write.
      }
    })
    const twoChunks = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3, 4]))
        controller.enqueue(new Uint8Array([5, 6, 7, 8]))
        controller.close()
      }
    })
    await expect(
      streamAndHashDownload(new Response(twoChunks), join(root, 'stalled.tar.gz'), {
        inactivityTimeoutMs: 40,
        fileStream: stalledSink
      })
    ).rejects.toThrow(/stalled/i)
    expect(stalledSink.destroyed).toBe(true)
    expect(stalledSink.listenerCount('drain')).toBe(0)

    // Truncated tar listings must be refused before extraction.
    expect(() =>
      assertTarListingSafe(
        { code: 0, stdout: 'orca-server/VERSION\n', stderr: '', outputTruncated: true },
        { code: 0, stdout: '-rw-r--r-- 0/0 10 orca-server/VERSION\n', stderr: '' }
      )
    ).toThrow(/exceeded inspection limits/i)

    // Caller signal combined with timeoutMs still enforces timeoutMs when caller signal stays un-aborted.
    const callerAbort = new AbortController()
    await expect(
      fetchWithVerifiedRedirects('https://example.invalid/manifest.json', {
        allowLoopbackHttp: false,
        signal: callerAbort.signal,
        timeoutMs: 30,
        fetcher: async (_input, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener(
              'abort',
              () => reject(new Error('combined-timeout-aborted')),
              { once: true }
            )
          })
      })
    ).rejects.toThrow(/combined-timeout-aborted/)

    // Non-signal-aware body stream is cancelled on inactivity timeout, and upstream body is cancelled on write failure.
    let stalledCancelled = false
    const ignoringBody = new ReadableStream<Uint8Array>({
      pull() {
        return new Promise<void>(() => undefined)
      },
      cancel() {
        stalledCancelled = true
      }
    })
    await expect(
      streamAndHashDownload(new Response(ignoringBody), join(root, 'ignore-abort.tar.gz'), {
        inactivityTimeoutMs: 30,
        fileStream: new Writable({
          write(_chunk, _enc, cb) {
            cb()
          }
        })
      })
    ).rejects.toThrow(/stalled/i)
    expect(stalledCancelled).toBe(true)

    let failedBodyCancelled = false
    const failingWriteBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3, 4]))
      },
      cancel() {
        failedBodyCancelled = true
      }
    })
    const diskFailSink = new Writable({
      write(_chunk, _enc, cb) {
        queueMicrotask(() => cb(new Error('EIO: disk write failed')))
      }
    })
    await expect(
      streamAndHashDownload(new Response(failingWriteBody), join(root, 'disk-fail.tar.gz'), {
        fileStream: diskFailSink
      })
    ).rejects.toThrow(/EIO/)
    expect(failedBodyCancelled).toBe(true)
  })
})
