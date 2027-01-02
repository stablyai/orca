import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import type * as NodeFs from 'node:fs'
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createRequire, Module } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const requireHere = createRequire(import.meta.url)
const updaterRequire = createRequire(requireHere.resolve('electron-updater'))
const electronId = updaterRequire.resolve('electron')
const runtime: {
  CancellationError: new () => Error
  CancellationToken: new () => EventEmitter & { cancel: () => void; dispose: () => void }
} = updaterRequire('builder-util-runtime')
const { CancellationError, CancellationToken } = runtime
const executorModule: {
  ElectronHttpExecutor: new () => object
} = updaterRequire('./electronHttpExecutor')
const { ElectronHttpExecutor } = executorModule
const OLD_BYTES = Buffer.from('A'.repeat(16) + 'B'.repeat(16))
const NEW_BYTES = Buffer.from('A'.repeat(16) + 'C'.repeat(16))

type FakeReqOpts = { hostname?: string; path?: string; headers?: Record<string, string> }
type MacUpdater = EventEmitter & {
  setFeedURL: (options: object) => void
  checkForUpdates: () => Promise<unknown>
  downloadUpdate: (token?: InstanceType<typeof CancellationToken>) => Promise<unknown>
  closeServerIfExists: () => void
}
class FakeRequest extends EventEmitter {
  aborted = false
  constructor(
    readonly options: FakeReqOpts,
    private readonly onEnd: (req: FakeRequest) => void
  ) {
    super()
  }
  abort(): void {
    this.aborted = true
    this.emit('abort')
  }
  end(): void {
    queueMicrotask(() => {
      this.emit('close')
      this.onEnd(this)
    })
  }
}

let root: string
let updater: MacUpdater
let previousElectron: NodeJS.Module | undefined
let rangeHandler: (req: FakeRequest) => void
let fullHandler: (req: FakeRequest) => void
let fullDownloadRequests: number
let latestYaml: Buffer
let staticRoutes: Record<string, Buffer>

const makeResponse = (statusCode: number, headers: Record<string, string> = {}) =>
  Object.assign(new PassThrough(), { statusCode, statusMessage: '', headers })

const respond = (req: FakeRequest, body: Buffer, statusCode = 200) => {
  const res = makeResponse(statusCode, { 'content-length': String(body.length) })
  req.emit('response', res)
  res.end(body)
  return res
}

const blockMap = (sizes: number[], checksums: string[]) =>
  gzipSync(JSON.stringify({ version: '2', files: [{ name: 'file', offset: 0, sizes, checksums }] }))

async function setFixture(oldBytes: Buffer, newBytes: Buffer, oldMap: Buffer, newMap: Buffer) {
  const sha512 = createHash('sha512').update(newBytes).digest('base64')
  latestYaml = Buffer.from(
    `version: 1.2.0\nfiles:\n  - url: Orca-1.2.0.zip\n    sha512: ${sha512}\n    size: ${newBytes.length}\npath: Orca-1.2.0.zip\nsha512: ${sha512}\nreleaseDate: '2026-01-01T00:00:00.000Z'`
  )
  staticRoutes = { '/Orca-1.0.0.zip.blockmap': oldMap, '/Orca-1.2.0.zip.blockmap': newMap }
  writeFileSync(join(root, 'cache', 'update.zip'), oldBytes)
  await updater.checkForUpdates()
}

function handleRequest(req: FakeRequest): void {
  const path = (req.options.path ?? '').split('?')[0]
  if (path.endsWith('.yml')) {
    respond(req, latestYaml)
    return
  }
  if (path in staticRoutes) {
    respond(req, staticRoutes[path])
    return
  }
  if (path === '/Orca-1.2.0.zip') {
    if (req.options.headers?.range ?? req.options.headers?.Range) {
      rangeHandler(req)
    } else {
      fullDownloadRequests += 1
      fullHandler(req)
    }
    return
  }
  req.emit('error', new Error(`Unexpected request: ${req.options.hostname ?? ''}${path}`))
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'orca-diff-cancel-'))
  fullDownloadRequests = 0
  fullHandler = (req) => respond(req, NEW_BYTES)
  vi.useFakeTimers({
    toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout']
  })
  mkdirSync(join(root, 'cache'), { recursive: true })
  const appUpdateConfigPath = join(root, 'app-update.yml')
  writeFileSync(appUpdateConfigPath, 'updaterCacheDirName: cache\n')

  previousElectron = requireHere.cache[electronId]
  requireHere.cache[electronId] = Object.assign(new Module(electronId), {
    exports: {
      autoUpdater: Object.assign(new EventEmitter(), {
        setFeedURL: () => {},
        checkForUpdates: () => {},
        quitAndInstall: () => {}
      }),
      net: { request: (opts: FakeReqOpts) => new FakeRequest(opts, handleRequest) },
      session: { fromPartition: () => ({}) }
    }
  })

  const updaterModule: {
    MacUpdater: new (options: undefined, app: object) => MacUpdater
  } = requireHere('electron-updater')
  const { MacUpdater: MacUpdaterCtor } = updaterModule
  updater = new MacUpdaterCtor(undefined, {
    version: '1.0.0',
    name: 'Orca',
    isPackaged: true,
    appUpdateConfigPath,
    userDataPath: root,
    baseCachePath: root,
    whenReady: async () => {}
  })
  Object.assign(updater, {
    httpExecutor: new ElectronHttpExecutor(),
    logger: null,
    autoDownload: false,
    autoInstallOnAppQuit: false,
    disableDifferentialDownload: false
  })
  updater.on('error', () => {})
  updater.on('download-progress', () => {})
  updater.setFeedURL({
    provider: 'generic',
    url: 'https://example.invalid',
    useMultipleRangeRequest: false
  })
  await setFixture(
    OLD_BYTES,
    NEW_BYTES,
    blockMap([16, 16], ['same', 'old']),
    blockMap([16, 16], ['same', 'new'])
  )
})

afterEach(() => {
  vi.useRealTimers()
  updater?.closeServerIfExists()
  if (previousElectron) {
    requireHere.cache[electronId] = previousElectron
  } else {
    delete requireHere.cache[electronId]
  }
  rmSync(root, { recursive: true, force: true })
})

const minute = 60_000

function expectDownloadedBytes(expectedFullRequests = 0): void {
  expect(fullDownloadRequests).toBe(expectedFullRequests)
  const actual = readFileSync(join(root, 'cache', 'pending', 'Orca-1.2.0.zip'))
  expect(actual.length).toBe(NEW_BYTES.length)
  expect(actual.equals(NEW_BYTES)).toBe(true)
}

it.each(['before headers', 'mid-body'])(
  'releases a stalled range %s for a retry',
  async (phase) => {
    const ready = new Promise<FakeRequest>((resolve) => {
      rangeHandler = (req) => {
        if (phase === 'mid-body') {
          const res = makeResponse(206, { 'content-length': '16' })
          req.emit('response', res)
          res.write(NEW_BYTES.subarray(16, 24))
        }
        resolve(req)
      }
    })
    const token = new CancellationToken()
    const download = updater.downloadUpdate(token)
    const request = await ready
    vi.advanceTimersByTime(5 * minute)
    expect(request.aborted).toBe(false)
    token.cancel()
    token.dispose()
    vi.advanceTimersByTime(minute)
    await expect(download).rejects.toBeInstanceOf(CancellationError)
    expect(request.aborted).toBe(true)

    rangeHandler = (req) => respond(req, NEW_BYTES.subarray(16), 206)
    await updater.downloadUpdate(new CancellationToken())
    expectDownloadedBytes()
  }
)

it('ends a cancelled range before a late redirect can hold the download', async () => {
  let redirectedRequests = 0
  const ready = new Promise<FakeRequest>((resolve) => {
    rangeHandler = (req) => {
      if (req.options.path?.includes('redirected=1')) {
        redirectedRequests += 1
        return
      }
      resolve(req)
    }
  })
  const token = new CancellationToken()
  const download = updater.downloadUpdate(token)
  const outcome = download.then(
    () => null,
    (error: unknown) => error
  )
  const request = await ready
  vi.advanceTimersByTime(5 * minute)
  expect(request.aborted).toBe(false)
  token.cancel()
  token.dispose()
  const abortedOnCancel = request.aborted
  request.emit('redirect', 302, 'GET', 'https://example.invalid/Orca-1.2.0.zip?redirected=1')
  await Promise.resolve()
  expect(redirectedRequests).toBe(0)
  expect(abortedOnCancel).toBe(true)
  expect(await outcome).toBeInstanceOf(CancellationError)

  rangeHandler = (req) => respond(req, NEW_BYTES.subarray(16), 206)
  await updater.downloadUpdate(new CancellationToken())
  expectDownloadedBytes()
})

it('keeps a range alive through four-minute pauses between chunks', async () => {
  rangeHandler = (req) => {
    const res = makeResponse(206, { 'content-length': '16' })
    req.emit('response', res)
    vi.advanceTimersByTime(4 * minute)
    res.write(NEW_BYTES.subarray(16, 24))
    vi.advanceTimersByTime(4 * minute)
    res.end(NEW_BYTES.subarray(24))
  }
  await updater.downloadUpdate(new CancellationToken())
  expectDownloadedBytes()
})

it('allows a queued range end to run after one overdue check on wake', async () => {
  rangeHandler = (req) => {
    respond(req, NEW_BYTES.subarray(16), 206)
    vi.setSystemTime(Date.now() + 60 * minute)
    vi.advanceTimersToNextTimer()
  }
  await updater.downloadUpdate(new CancellationToken())
  expectDownloadedBytes()
})

it('aborts a cancelled full download before headers so a retry writes the expected file', async () => {
  Object.assign(updater, { disableDifferentialDownload: true })
  const ready = new Promise<FakeRequest>((resolve) => {
    fullHandler = (req) => resolve(req)
  })
  const token = new CancellationToken()
  const download = updater.downloadUpdate(token)
  const request = await ready
  token.cancel()
  token.dispose()
  await expect(download).rejects.toBeInstanceOf(CancellationError)
  expect(request.aborted).toBe(true)

  fullHandler = (req) => respond(req, NEW_BYTES)
  await updater.downloadUpdate(new CancellationToken())
  expectDownloadedBytes(2)
})

it('does not start a copy after a same-tick cancel at range 100', async () => {
  const oldBytes = Buffer.from('A')
  const newBytes = Buffer.from('BA'.repeat(101))
  const sizes = Array.from({ length: 202 }, () => 1)
  const checksums = Array.from({ length: 202 }, (_, i) => (i % 2 === 0 ? `new-${i}` : 'same'))
  await setFixture(oldBytes, newBytes, blockMap([1], ['same']), blockMap(sizes, checksums))

  const token = new CancellationToken()
  let ranges = 0
  rangeHandler = (req) => {
    respond(req, Buffer.from('B'), 206)
    if (++ranges === 100) {
      token.cancel()
    }
  }

  const download = updater.downloadUpdate(token)
  await expect(download).rejects.toBeInstanceOf(CancellationError)
  expect(ranges).toBe(100)

  const sentinelPath = join(root, 'sentinel')
  writeFileSync(sentinelPath, 'Z'.repeat(64))
  const sentinelFd = openSync(sentinelPath, 'r')
  const nodeFs: typeof NodeFs = requireHere('node:fs')
  const readSpy = vi.spyOn(nodeFs, 'read')
  try {
    vi.advanceTimersByTime(1000)
    await new Promise<void>((resolve) => setImmediate(resolve))
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(readSpy).not.toHaveBeenCalled()
  } finally {
    readSpy.mockRestore()
    closeSync(sentinelFd)
    token.dispose()
  }
})

it('detaches the cancel listener after an HTTP or request error', async () => {
  fullHandler = (req) => req.emit('error', new Error('fallback failed'))

  const httpToken = new CancellationToken()
  rangeHandler = (req) => respond(req, Buffer.alloc(0), 500)
  await expect(updater.downloadUpdate(httpToken)).rejects.toThrow('fallback failed')

  const requestErrorToken = new CancellationToken()
  rangeHandler = (req) => req.emit('error', new Error('connection reset'))
  await expect(updater.downloadUpdate(requestErrorToken)).rejects.toThrow('fallback failed')

  try {
    expect({
      httpError: httpToken.listenerCount('cancel'),
      requestError: requestErrorToken.listenerCount('cancel')
    }).toEqual({ httpError: 0, requestError: 0 })
  } finally {
    httpToken.dispose()
    requestErrorToken.dispose()
  }
})
