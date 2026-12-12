import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setMainHttpClient } from '../../network/http-client'
import { ensureScrcpyServerJar, scrcpyServerJarPath } from './scrcpy-server-download'
import { SCRCPY_SERVER_VERSION } from './scrcpy-server-deploy'

const appState = vi.hoisted(() => ({ userDataDir: '' }))

vi.mock('../../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getPath: () => appState.userDataDir })
}))

const DOWNLOAD_URL = `https://github.com/Genymobile/scrcpy/releases/download/v${SCRCPY_SERVER_VERSION}/scrcpy-server-v${SCRCPY_SERVER_VERSION}`
const ASSET_URL = 'https://objects.githubusercontent.com/scrcpy-server.jar'

function stubMainHttpFetch(
  fetch: (url: string, init?: RequestInit) => Promise<Response>
): string[] {
  const asked: string[] = []
  setMainHttpClient({
    fetch: (url, init) => {
      asked.push(url)
      return fetch(url, init)
    },
    proxySession: () => null
  })
  return asked
}

beforeEach(() => {
  appState.userDataDir = mkdtempSync(join(tmpdir(), 'orca-scrcpy-download-'))
})

afterEach(() => {
  setMainHttpClient(null)
  rmSync(appState.userDataDir, { recursive: true, force: true })
})

describe('ensureScrcpyServerJar', () => {
  it('follows the release asset redirect through the app HTTP client and caches the body', async () => {
    const bytes = Buffer.alloc(12_000, 7)
    const asked = stubMainHttpFetch((url) =>
      Promise.resolve(
        url === DOWNLOAD_URL
          ? new Response(null, { status: 302, headers: { location: ASSET_URL } })
          : new Response(bytes, { status: 200 })
      )
    )

    const jarPath = await ensureScrcpyServerJar()

    expect(asked).toEqual([DOWNLOAD_URL, ASSET_URL])
    expect(jarPath).toBe(scrcpyServerJarPath())
    const written = readFileSync(jarPath)
    expect(written.length).toBe(bytes.length)
    expect(written.equals(bytes)).toBe(true)
  })

  it('refuses a redirect that downgrades to http', async () => {
    stubMainHttpFetch(() =>
      Promise.resolve(
        new Response(null, {
          status: 302,
          headers: { location: 'http://objects.example/scrcpy.jar' }
        })
      )
    )

    await expect(ensureScrcpyServerJar()).rejects.toThrow(/non-https redirect/)
  })

  it('rejects a non-200 response and leaves no partial jar behind', async () => {
    stubMainHttpFetch(() => Promise.resolve(new Response(null, { status: 404 })))

    await expect(ensureScrcpyServerJar()).rejects.toThrow(/HTTP 404/)
    expect(statSync(scrcpyServerJarPath(), { throwIfNoEntry: false })).toBeUndefined()
  })
})
