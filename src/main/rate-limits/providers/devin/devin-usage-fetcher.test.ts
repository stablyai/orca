import { homedir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  getAppEnvironment,
  hasAppEnvironment,
  setAppEnvironment,
  type AppEnvironment
} from '../../../../shared/app-lifecycle/app-environment'
import { fetchDevinRateLimits } from './devin-usage-fetcher'

const io = vi.hoisted(() => ({
  openLocalRegularFile: vi.fn(),
  readLocalFileBounded: vi.fn()
}))
const http = vi.hoisted(() => ({ fetch: vi.fn() }))
const accounts = vi.hoisted(() => ({
  launchEnvironment: vi.fn((): Record<string, string> => ({}))
}))

vi.mock('../../../filesystem/local-file-io/local-regular-file-read', () => ({
  openLocalRegularFile: io.openLocalRegularFile,
  readLocalFileBounded: io.readLocalFileBounded
}))
vi.mock('../../../network/http-client', () => ({
  getMainHttpClient: () => ({ fetch: http.fetch })
}))
vi.mock('../../../managed-data-accounts/service', () => ({
  getManagedDataAccountService: () => ({
    launchEnvironment: accounts.launchEnvironment
  })
}))

const APP_ENVIRONMENT = Symbol.for('orca.host.appEnvironment')
const hostPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
const managedPath = join('/profiles/devin-a/data', 'devin', 'credentials.toml')
const systemPath = join(homedir(), '.local', 'share', 'devin', 'credentials.toml')
const devinHomeCredentials = join('/opt/devin', 'credentials.toml')

const testApp: AppEnvironment = {
  getPath: () => '/tmp/orca-devin-usage',
  getAppPath: () => '/tmp/orca-devin-usage/app',
  getVersion: () => '0.0.0-test',
  isPackaged: () => false,
  onWillQuit: () => {},
  exit: () => {},
  getAppMetrics: () => []
}

let previousApp: AppEnvironment | null = null
let opened: string[] = []

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { configurable: true, value: platform })
}

function credentialFile(origin: string): string {
  return `windsurf_api_key = "devin-test-key"\napi_server_url = "${origin}"\n`
}

function installFiles(files: Record<string, string>): void {
  io.openLocalRegularFile.mockImplementation(async (filePath: string) => {
    opened.push(filePath)
    const toml = files[filePath]
    if (toml === undefined) {
      throw Object.assign(new Error(`ENOENT: ${filePath}`), { code: 'ENOENT' })
    }
    return {
      handle: { close: async () => {} },
      stats: { size: Buffer.byteLength(toml) }
    }
  })
  io.readLocalFileBounded.mockImplementation(async (_handle: unknown, _limit: number) => {
    const filePath = opened.at(-1)
    const toml = filePath === undefined ? undefined : files[filePath]
    if (toml === undefined) {
      throw new Error('missing credential bytes')
    }
    return Buffer.from(toml)
  })
}

function usageBody(remainingDaily: number): string {
  return JSON.stringify({
    userStatus: {
      planStatus: {
        dailyQuotaRemainingPercent: remainingDaily,
        weeklyQuotaRemainingPercent: 80
      }
    }
  })
}

function installOriginFetch(): void {
  const remainingByOrigin: Record<string, number> = {
    'https://managed.example': 40,
    'https://devin-home.example': 25,
    'https://system.example': 10
  }
  http.fetch.mockImplementation(async (url: string | URL) => {
    const remaining = remainingByOrigin[new URL(String(url)).origin] ?? 0
    return new Response(usageBody(remaining), { status: 200 })
  })
}

beforeEach(() => {
  opened = []
  io.openLocalRegularFile.mockReset()
  io.readLocalFileBounded.mockReset()
  http.fetch.mockReset()
  accounts.launchEnvironment.mockReset()
  accounts.launchEnvironment.mockReturnValue({})
  setPlatform('linux')
  vi.stubEnv('DEVIN_HOME', '')
  vi.stubEnv('XDG_DATA_HOME', '')
  vi.stubEnv('APPDATA', '')
  previousApp = hasAppEnvironment() ? getAppEnvironment() : null
  setAppEnvironment(testApp)
})

afterEach(() => {
  if (hostPlatform) {
    Object.defineProperty(process, 'platform', hostPlatform)
  }
  vi.unstubAllEnvs()
  vi.useRealTimers()
  if (previousApp) {
    setAppEnvironment(previousApp)
  } else {
    Reflect.deleteProperty(globalThis, APP_ENVIRONMENT)
  }
})

it('reads the selected managed login instead of DEVIN_HOME or the system data home', async () => {
  vi.stubEnv('DEVIN_HOME', '/opt/devin/cli')
  vi.stubEnv('XDG_DATA_HOME', '/var/not-used')
  accounts.launchEnvironment.mockReturnValue({ XDG_DATA_HOME: '/profiles/devin-a/data' })
  installFiles({
    [managedPath]: credentialFile('https://managed.example'),
    [systemPath]: credentialFile('https://system.example'),
    [devinHomeCredentials]: credentialFile('https://devin-home.example')
  })
  installOriginFetch()

  const result = await fetchDevinRateLimits(new AbortController().signal)

  expect(accounts.launchEnvironment).toHaveBeenCalledWith('devin')
  expect(opened).toEqual([managedPath])
  expect(result).toMatchObject({
    provider: 'devin',
    status: 'ok',
    session: { usedPercent: 60 },
    weekly: { usedPercent: 20 }
  })
  expect(http.fetch).toHaveBeenCalledWith(
    'https://managed.example/exa.seat_management_pb.SeatManagementService/GetUserStatus',
    expect.objectContaining({ method: 'POST' })
  )
})

it('reads the system default credentials when System Default is selected', async () => {
  installFiles({
    [systemPath]: credentialFile('https://system.example'),
    [devinHomeCredentials]: credentialFile('https://devin-home.example')
  })
  installOriginFetch()

  const result = await fetchDevinRateLimits(new AbortController().signal)

  expect(opened).toEqual([systemPath])
  expect(result.session?.usedPercent).toBe(90)
  expect(http.fetch).toHaveBeenCalledWith(
    'https://system.example/exa.seat_management_pb.SeatManagementService/GetUserStatus',
    expect.objectContaining({ method: 'POST' })
  )
})

it('reads credentials beside DEVIN_HOME when System Default is selected', async () => {
  vi.stubEnv('DEVIN_HOME', '/opt/devin/cli')
  vi.stubEnv('XDG_DATA_HOME', '/var/not-used')
  installFiles({
    [systemPath]: credentialFile('https://system.example'),
    [join('/var/not-used', 'devin', 'credentials.toml')]: credentialFile('https://system.example'),
    [devinHomeCredentials]: credentialFile('https://devin-home.example')
  })
  installOriginFetch()

  const result = await fetchDevinRateLimits(new AbortController().signal)

  expect(opened).toEqual([devinHomeCredentials])
  expect(result.session?.usedPercent).toBe(75)
  expect(http.fetch).toHaveBeenCalledWith(
    'https://devin-home.example/exa.seat_management_pb.SeatManagementService/GetUserStatus',
    expect.objectContaining({ method: 'POST' })
  )
})

it('reports a managed login with no credentials as signed out and does not read the system file', async () => {
  vi.stubEnv('DEVIN_HOME', '/opt/devin/cli')
  vi.stubEnv('XDG_DATA_HOME', '/var/not-used')
  accounts.launchEnvironment.mockReturnValue({ XDG_DATA_HOME: '/profiles/devin-a/data' })
  installFiles({
    [systemPath]: credentialFile('https://system.example'),
    [devinHomeCredentials]: credentialFile('https://devin-home.example')
  })
  installOriginFetch()

  const result = await fetchDevinRateLimits(new AbortController().signal)

  expect(opened).toEqual([managedPath])
  expect(http.fetch).not.toHaveBeenCalled()
  expect(result).toMatchObject({
    provider: 'devin',
    status: 'unavailable',
    session: null,
    weekly: null,
    usageMetadata: { failureKind: 'missing-credentials' }
  })
})

it('rejects managed Devin quota on native Windows without reading credentials', async () => {
  setPlatform('win32')
  accounts.launchEnvironment.mockReturnValue({ XDG_DATA_HOME: '/profiles/devin-a/data' })
  installFiles({
    [managedPath]: credentialFile('https://managed.example')
  })

  const result = await fetchDevinRateLimits(new AbortController().signal)

  expect(opened).toEqual([])
  expect(http.fetch).not.toHaveBeenCalled()
  expect(result).toMatchObject({
    provider: 'devin',
    status: 'unavailable',
    usageMetadata: { failureKind: 'usage-unavailable' }
  })
})

it('rejects an http API origin', async () => {
  installFiles({
    [systemPath]: credentialFile('http://devin-status.example')
  })

  const result = await fetchDevinRateLimits(new AbortController().signal)

  expect(http.fetch).not.toHaveBeenCalled()
  expect(result).toMatchObject({
    provider: 'devin',
    status: 'unavailable',
    usageMetadata: { failureKind: 'parse' }
  })
})

it('classifies 401 as an expired token', async () => {
  installFiles({ [systemPath]: credentialFile('https://devin-status.example') })
  http.fetch.mockResolvedValue(new Response('', { status: 401 }))

  const result = await fetchDevinRateLimits(new AbortController().signal)

  expect(result).toMatchObject({
    status: 'unavailable',
    usageMetadata: { failureKind: 'stale-token' }
  })
})

it('waits out retry-after on 429', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const now = Date.parse('2026-12-01T12:00:00.000Z')
  vi.setSystemTime(now)
  installFiles({ [systemPath]: credentialFile('https://devin-status.example') })
  http.fetch.mockResolvedValue(new Response('', { status: 429, headers: { 'retry-after': '30' } }))

  const result = await fetchDevinRateLimits(new AbortController().signal)

  expect(result).toMatchObject({
    status: 'unavailable',
    usageMetadata: { failureKind: 'rate-limited', retryAtMs: now + 30_000 }
  })
})

it('classifies other HTTP statuses as a server error', async () => {
  installFiles({ [systemPath]: credentialFile('https://devin-status.example') })
  http.fetch.mockResolvedValue(new Response('', { status: 503 }))

  const result = await fetchDevinRateLimits(new AbortController().signal)

  expect(result).toMatchObject({
    status: 'unavailable',
    usageMetadata: { failureKind: 'server' }
  })
})
