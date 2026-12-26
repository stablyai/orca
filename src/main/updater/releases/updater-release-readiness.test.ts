import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { mainHttpFetchMock, netRequestMock, appState } = vi.hoisted(() => ({
  mainHttpFetchMock: vi.fn(),
  netRequestMock: vi.fn(),
  appState: { isPackaged: true }
}))

vi.mock('electron', () => ({
  app: appState,
  net: { request: netRequestMock }
}))
vi.mock('../../network/http-client', () => ({
  getMainHttpClient: () => ({ fetch: mainHttpFetchMock, proxySession: () => null })
}))

const ORIGINAL_PLATFORM = process.platform
const ORIGINAL_ARCH = process.arch
const ORIGINAL_RESOURCES_PATH = process.resourcesPath
const RELEASES = 'https://github.com/stablyai/orca/releases'

const tempDirs: string[] = []

function makeTempResourcesDir(marker?: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-readiness-test-'))
  tempDirs.push(dir)
  if (marker !== undefined) {
    writeFileSync(join(dir, 'package-type'), marker, 'utf8')
  }
  return dir
}

function setPlatform(platform: NodeJS.Platform, arch = 'x64'): void {
  Object.defineProperty(process, 'platform', { value: platform })
  Object.defineProperty(process, 'arch', { value: arch })
}

function setResourcesPath(value: string): void {
  Object.defineProperty(process, 'resourcesPath', { value, configurable: true })
}

function makeManifest(files: string[]): string {
  return [
    'version: 1.4.320',
    'files:',
    ...files.flatMap((file) => [`  - url: ${file}`, '    sha512: deadbeef']),
    `path: ${files[0] ?? ''}`
  ].join('\n')
}

function mockHeadRequests(
  handler: (opts: { url: string; redirect: string }, request: EventEmitter) => void
) {
  const calls: { url: string; redirect: string }[] = []
  netRequestMock.mockImplementation((opts: { url: string; redirect: string }) => {
    calls.push({ url: opts.url, redirect: opts.redirect })
    const request = Object.assign(new EventEmitter(), {
      abort: vi.fn(),
      end: () => {
        queueMicrotask(() => handler(opts, request))
      }
    })
    return request
  })
  return calls
}

beforeEach(() => {
  vi.resetModules()
  mainHttpFetchMock.mockReset()
  netRequestMock.mockReset()
  appState.isPackaged = true
})

afterEach(() => {
  setPlatform(ORIGINAL_PLATFORM, ORIGINAL_ARCH)
  setResourcesPath(ORIGINAL_RESOURCES_PATH)
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('updater-release-readiness', () => {
  it.each(['linux', 'darwin', 'win32'] as const)(
    'uses redirect: manual for GitHub release assets on %s and accepts expected storage redirects and direct 200',
    async (platform) => {
      setPlatform(platform, 'x64')
      if (platform === 'linux') {
        setResourcesPath(makeTempResourcesDir('AppImage'))
      }
      const asset =
        platform === 'darwin'
          ? 'orca-mac.zip'
          : platform === 'win32'
            ? 'orca-setup.exe'
            : 'orca-linux.AppImage'
      mainHttpFetchMock.mockResolvedValue(new Response(makeManifest([asset]), { status: 200 }))

      const redirectCalls = mockHeadRequests((_opts, req) => {
        req.emit(
          'redirect',
          302,
          'GET',
          'https://release-assets.githubusercontent.com/github-production-release-asset/asset'
        )
      })
      const { getPlatformManifestStatus } = await import('./updater-release-readiness')

      await expect(getPlatformManifestStatus('v1.4.320')).resolves.toEqual({
        readiness: 'ready',
        daemonProtocolVersion: null
      })
      expect(redirectCalls).toEqual([
        {
          url: `${RELEASES}/download/v1.4.320/${asset}`,
          redirect: 'manual'
        }
      ])

      // Direct 200 responses remain accepted.
      mainHttpFetchMock.mockResolvedValue(new Response(makeManifest([asset]), { status: 200 }))
      mockHeadRequests((_opts, req) => {
        req.emit('response', { statusCode: 200 })
      })
      await expect(getPlatformManifestStatus('v1.4.321')).resolves.toEqual({
        readiness: 'ready',
        daemonProtocolVersion: null
      })
    }
  )

  it.each([
    'https://github.com/login?return_to=%2Fstablyai%2Forca',
    'https://sso.corp.example.com/auth',
    'http://objects.githubusercontent.com/insecure'
  ])('rejects unrelated or insecure redirect target %s as unavailable', async (badRedirect) => {
    setPlatform('linux', 'x64')
    setResourcesPath(makeTempResourcesDir('AppImage'))
    mainHttpFetchMock.mockResolvedValue(
      new Response(makeManifest(['orca-linux.AppImage']), { status: 200 })
    )
    mockHeadRequests((_opts, req) => {
      req.emit('redirect', 302, 'GET', badRedirect)
    })

    const { getPlatformManifestStatus } = await import('./updater-release-readiness')
    await expect(getPlatformManifestStatus('v1.4.322')).resolves.toEqual({
      readiness: 'unavailable',
      daemonProtocolVersion: null
    })
  })

  it('aborts in-flight readiness probes when the signal cancels', async () => {
    setPlatform('darwin', 'arm64')
    const controller = new AbortController()
    mainHttpFetchMock.mockResolvedValue(
      new Response(makeManifest(['orca-mac.zip']), { status: 200 })
    )
    netRequestMock.mockImplementation(() => {
      const request = Object.assign(new EventEmitter(), {
        abort: vi.fn(),
        end: () => {
          queueMicrotask(() => controller.abort())
        }
      })
      return request
    })

    const { getPlatformManifestStatus } = await import('./updater-release-readiness')
    await expect(getPlatformManifestStatus('v1.4.323', controller.signal)).resolves.toEqual({
      readiness: 'unavailable',
      daemonProtocolVersion: null
    })
  })

  it.each([
    { marker: 'AppImage', expectedAsset: 'orca-linux.AppImage' },
    { marker: 'deb', expectedAsset: 'orca-ide_1.4.320_amd64.deb' },
    { marker: 'rpm', expectedAsset: 'orca-ide-1.4.320.x86_64.rpm' }
  ])(
    'filters Linux manifest probes to only the matching $marker asset',
    async ({ marker, expectedAsset }) => {
      setPlatform('linux', 'x64')
      setResourcesPath(makeTempResourcesDir(marker))
      const allLinuxAssets = [
        'orca-linux.AppImage',
        'orca-ide_1.4.320_amd64.deb',
        'orca-ide-1.4.320.x86_64.rpm'
      ]
      mainHttpFetchMock.mockResolvedValue(
        new Response(makeManifest(allLinuxAssets), { status: 200 })
      )
      const calls = mockHeadRequests((_opts, req) => {
        req.emit('redirect', 302, 'GET', 'https://objects.githubusercontent.com/asset')
      })

      const { getPlatformManifestStatus } = await import('./updater-release-readiness')
      await expect(getPlatformManifestStatus('v1.4.324')).resolves.toEqual({
        readiness: 'ready',
        daemonProtocolVersion: null
      })
      expect(calls).toEqual([
        {
          url: `${RELEASES}/download/v1.4.324/${expectedAsset}`,
          redirect: 'manual'
        }
      ])
    }
  )

  it('falls back to probing all Linux manifest assets when none matches the running package type', async () => {
    setPlatform('linux', 'x64')
    setResourcesPath(makeTempResourcesDir('deb'))
    const fallbackAssets = ['orca-linux.AppImage', 'orca-installer.bin']
    mainHttpFetchMock.mockResolvedValue(new Response(makeManifest(fallbackAssets), { status: 200 }))
    const calls = mockHeadRequests((_opts, req) => {
      req.emit('redirect', 302, 'GET', 'https://objects.githubusercontent.com/asset')
    })

    const { getPlatformManifestStatus } = await import('./updater-release-readiness')
    await expect(getPlatformManifestStatus('v1.4.325')).resolves.toEqual({
      readiness: 'ready',
      daemonProtocolVersion: null
    })
    expect(calls.map((c) => c.url)).toEqual([
      `${RELEASES}/download/v1.4.325/orca-linux.AppImage`,
      `${RELEASES}/download/v1.4.325/orca-installer.bin`
    ])
  })
})
