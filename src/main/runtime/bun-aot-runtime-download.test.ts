import { createHash } from 'node:crypto'
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import { resolveBunAotRolloutPlatform } from './bun-aot-rollout-platform'
import {
  BunAotDownloadError,
  bunAotCliEnabledMarkerPath,
  createBunAotCliMarkerSync,
  downloadAndVerifyBunAotBinary,
  bunAotRuntimeInstallPath,
  resolveAvailableBunAotBinary
} from './bun-aot-runtime-download'

const PAYLOAD = Buffer.from('#!/bin/sh\necho ok\n')
const PAYLOAD_SHA256 = createHash('sha256').update(PAYLOAD).digest('hex')

async function startFixtureServer(
  shaHandler: (res: ServerResponse) => void
): Promise<{ server: Server; url: string }> {
  const server = createServer((req, res) => {
    if (req.url === '/orca-runtime') {
      res.writeHead(200, { 'content-length': String(PAYLOAD.byteLength) })
      res.end(PAYLOAD)
      return
    }
    if (req.url === '/orca-runtime.sha256') {
      shaHandler(res)
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Failed to bind test server')
  }
  return { server, url: `http://127.0.0.1:${String(address.port)}/orca-runtime` }
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

describe('downloadAndVerifyBunAotBinary fail-closed security boundary', () => {
  const cleanups: (() => Promise<void>)[] = []

  afterEach(async () => {
    setMainHttpClient(null)
    while (cleanups.length > 0) {
      await cleanups.pop()?.()
    }
  })

  async function makeInstallPath(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'bun-aot-dl-test-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))
    return join(dir, 'orca-runtime')
  }

  async function mountServer(shaHandler: (res: ServerResponse) => void): Promise<string> {
    const { server, url } = await startFixtureServer(shaHandler)
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())))
    return url
  }

  it('rejects and leaves no binary installed when .sha256 is missing, malformed, or mismatched', async () => {
    const cases: {
      label: string
      expectedCode: BunAotDownloadError['code']
      handler: (res: ServerResponse) => void
    }[] = [
      {
        label: '404 missing',
        expectedCode: 'checksum_missing',
        handler: (res) => {
          res.writeHead(404)
          res.end('not found')
        }
      },
      {
        label: 'malformed',
        expectedCode: 'checksum_invalid',
        handler: (res) => {
          res.writeHead(200)
          res.end('not-a-sha256-digest\n')
        }
      },
      {
        label: 'mismatch',
        expectedCode: 'checksum_mismatch',
        handler: (res) => {
          res.writeHead(200)
          res.end(`${'0'.repeat(64)}  orca-runtime\n`)
        }
      }
    ]

    for (const testCase of cases) {
      const installPath = await makeInstallPath()
      const url = await mountServer(testCase.handler)
      let caught: unknown
      try {
        await downloadAndVerifyBunAotBinary({
          url,
          installPath,
          platform: 'linux',
          signal: new AbortController().signal,
          onProgress: () => {},
          onVerifying: () => {}
        })
      } catch (error) {
        caught = error
      }
      if (!(caught instanceof BunAotDownloadError)) {
        throw new Error(`Expected BunAotDownloadError for ${testCase.label}`)
      }
      expect(caught.code, testCase.label).toBe(testCase.expectedCode)
      expect(await exists(installPath), testCase.label).toBe(false)
      expect(await exists(`${installPath}.download.tmp`), testCase.label).toBe(false)
    }
  })

  it('aborts cleanly during verification without installing the binary', async () => {
    const installPath = await makeInstallPath()
    const url = await mountServer((res) => {
      res.writeHead(200)
      res.end(`${PAYLOAD_SHA256}  orca-runtime\n`)
    })
    const controller = new AbortController()
    let caught: unknown
    try {
      await downloadAndVerifyBunAotBinary({
        url,
        installPath,
        platform: 'linux',
        signal: controller.signal,
        onProgress: () => {},
        onVerifying: () => controller.abort()
      })
    } catch (error) {
      caught = error
    }
    if (!(caught instanceof BunAotDownloadError)) {
      throw new Error('Expected BunAotDownloadError on abort')
    }
    expect(caught.code).toBe('aborted')
    expect(await exists(installPath)).toBe(false)
    expect(await exists(`${installPath}.download.tmp`)).toBe(false)
  })

  it('installs the binary when .sha256 matches, fetching both through the main HTTP client', async () => {
    const installPath = await makeInstallPath()
    const url = await mountServer((res) => {
      res.writeHead(200)
      res.end(`${PAYLOAD_SHA256}  orca-runtime\n`)
    })
    const mainFetch = vi.fn(fetch)
    setMainHttpClient({ fetch: mainFetch, proxySession: () => null })
    const result = await downloadAndVerifyBunAotBinary({
      url,
      installPath,
      platform: 'linux',
      signal: new AbortController().signal,
      onProgress: () => {},
      onVerifying: () => {}
    })
    expect(result.downloadedBytes).toBe(PAYLOAD.byteLength)
    const installed = await readFile(installPath)
    expect(installed.byteLength).toBe(PAYLOAD.byteLength)
    expect(installed.equals(PAYLOAD)).toBe(true)
    expect(mainFetch.mock.calls.map((call) => call[0])).toEqual([url, `${url}.sha256`])
  })

  it('resumes a mid-stream drop via Range 206 and verifies the full SHA-256', async () => {
    const installPath = await makeInstallPath()
    const splitAt = 7
    const seenRanges: (string | undefined)[] = []
    const server = createServer((req, res) => {
      if (req.url === '/orca-runtime') {
        const range = req.headers.range
        seenRanges.push(range)
        if (!range) {
          res.writeHead(200, { 'content-length': String(PAYLOAD.byteLength) })
          res.flushHeaders()
          // Flush the first chunk across TCP before dropping the socket mid-stream.
          res.write(PAYLOAD.subarray(0, splitAt), () => {
            setTimeout(() => res.destroy(), 20)
          })
          return
        }
        const match = /^bytes=(\d+)-$/.exec(range)
        const start = match ? Number(match[1]) : 0
        const rest = PAYLOAD.subarray(start)
        res.writeHead(206, {
          'content-length': String(rest.byteLength),
          'content-range': `bytes ${String(start)}-${String(PAYLOAD.byteLength - 1)}/${String(PAYLOAD.byteLength)}`
        })
        res.end(rest)
        return
      }
      if (req.url === '/orca-runtime.sha256') {
        res.writeHead(200)
        res.end(`${PAYLOAD_SHA256}  orca-runtime\n`)
        return
      }
      res.writeHead(404)
      res.end()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())))
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('Failed to bind range test server')
    }
    const url = `http://127.0.0.1:${String(address.port)}/orca-runtime`
    const result = await downloadAndVerifyBunAotBinary({
      url,
      installPath,
      platform: 'linux',
      signal: new AbortController().signal,
      onProgress: () => {},
      onVerifying: () => {},
      retryDelayMs: 0
    })
    expect(seenRanges).toEqual([undefined, `bytes=${String(splitAt)}-`])
    expect(result.downloadedBytes).toBe(PAYLOAD.byteLength)
    expect((await readFile(installPath)).equals(PAYLOAD)).toBe(true)
  })

  it('classifies exhausted mid-stream drops as network_error without leaving partial files', async () => {
    const installPath = await makeInstallPath()
    const server = createServer((req, res) => {
      if (req.url === '/orca-runtime') {
        res.writeHead(200, { 'content-length': String(PAYLOAD.byteLength) })
        res.write(PAYLOAD.subarray(0, 4))
        res.destroy()
        return
      }
      res.writeHead(404)
      res.end()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())))
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('Failed to bind drop test server')
    }
    const url = `http://127.0.0.1:${String(address.port)}/orca-runtime`
    let caught: unknown
    try {
      await downloadAndVerifyBunAotBinary({
        url,
        installPath,
        platform: 'linux',
        signal: new AbortController().signal,
        onProgress: () => {},
        onVerifying: () => {},
        retryDelayMs: 0
      })
    } catch (error) {
      caught = error
    }
    if (!(caught instanceof BunAotDownloadError)) {
      throw new Error('Expected BunAotDownloadError on exhausted stream drop')
    }
    expect(caught.code).toBe('network_error')
    expect(await exists(installPath)).toBe(false)
    expect(await exists(`${installPath}.download.tmp`)).toBe(false)
  })
})

it('does not write the CLI marker for an update queued before the runtime was switched off', async () => {
  const userDataPath = await mkdtemp(join(tmpdir(), 'bun-aot-marker-test-'))
  try {
    let enabled = true
    const sync = createBunAotCliMarkerSync({
      userDataPath,
      appVersion: '1.2.3',
      isEnabled: () => enabled
    })
    const markerPath = bunAotCliEnabledMarkerPath(userDataPath, '1.2.3')
    await sync(true)
    expect(await exists(markerPath)).toBe(true)

    const queuedWhileOn = sync(true)
    enabled = false
    await queuedWhileOn
    expect(await exists(markerPath)).toBe(false)
  } finally {
    await rm(userDataPath, { recursive: true, force: true })
  }
})

describe('resolveBunAotRolloutPlatform', () => {
  it('ramps macOS versions whose own SQLite cannot read chats separately', () => {
    expect(resolveBunAotRolloutPlatform('darwin', '22.6.0')).toBe('darwin-pre-14.6')
    expect(resolveBunAotRolloutPlatform('darwin', '23.1.0')).toBe('darwin-pre-14.6')
    expect(resolveBunAotRolloutPlatform('darwin', '23.6.0')).toBe('darwin')
    expect(resolveBunAotRolloutPlatform('darwin', '24.0.0')).toBe('darwin')
    expect(resolveBunAotRolloutPlatform('linux', '5.15.0-91-generic')).toBe('linux')
  })
})

describe('macOS runtime SQLite library', () => {
  it('never uses or installs a macOS runtime without its library', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bun-aot-sqlite-'))
    const installPath = bunAotRuntimeInstallPath(dir, '1.2.3', 'darwin')
    const { server, url } = await startFixtureServer((res) => res.end(PAYLOAD_SHA256))
    try {
      // The fixture serves only the binary, as releases before the library did.
      await expect(
        downloadAndVerifyBunAotBinary({
          url,
          installPath,
          platform: 'darwin',
          signal: new AbortController().signal,
          retryDelayMs: 1,
          onProgress: () => {},
          onVerifying: () => {}
        })
      ).rejects.toMatchObject({ code: 'http_error', httpStatus: 404 })
      expect(await exists(installPath)).toBe(false)

      await writeFile(installPath, PAYLOAD, { mode: 0o755 })
      const find = (platform: 'darwin' | 'linux') =>
        resolveAvailableBunAotBinary({ userDataPath: dir, appVersion: '1.2.3', platform })
      expect(await find('darwin')).toBeNull()
      expect(await find('linux')).toEqual({ path: installPath, bundled: false })
      await writeFile(`${installPath}.libsqlite3.dylib`, 'library')
      expect(await find('darwin')).toEqual({ path: installPath, bundled: false })
    } finally {
      server.close()
      await rm(dir, { recursive: true, force: true })
    }
  })
})
