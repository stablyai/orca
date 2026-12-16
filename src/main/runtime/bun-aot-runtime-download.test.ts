import { createHash } from 'node:crypto'
import { access, mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer, type Server, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import {
  BunAotDownloadError,
  bunAotCliEnabledMarkerPath,
  createBunAotCliMarkerSync,
  downloadAndVerifyBunAotBinary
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
