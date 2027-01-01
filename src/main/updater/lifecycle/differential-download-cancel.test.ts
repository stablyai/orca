import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire, Module } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, expect, it } from 'vitest'

const requireHere = createRequire(import.meta.url)
const updaterRequire = createRequire(requireHere.resolve('electron-updater'))
const electronId = updaterRequire.resolve('electron')
const { CancellationError, CancellationToken } = updaterRequire('builder-util-runtime') as {
  CancellationError: new () => Error
  CancellationToken: new () => { cancel: () => void; dispose: () => void }
}
const { ElectronHttpExecutor } = updaterRequire('./electronHttpExecutor') as {
  ElectronHttpExecutor: new () => object
}

const OLD_BYTES = Buffer.from('A'.repeat(16) + 'B'.repeat(16))
const NEW_BYTES = Buffer.from('A'.repeat(16) + 'C'.repeat(16))
const NEW_SHA512 = createHash('sha512').update(NEW_BYTES).digest('base64')
const OLD_BLOCKMAP = gzipSync(
  JSON.stringify({
    version: '2',
    files: [{ name: 'file', offset: 0, sizes: [16, 16], checksums: ['same', 'old'] }]
  })
)
const NEW_BLOCKMAP = gzipSync(
  JSON.stringify({
    version: '2',
    files: [{ name: 'file', offset: 0, sizes: [16, 16], checksums: ['same', 'new'] }]
  })
)
const LATEST_MAC_YAML = [
  'version: 1.2.0',
  'files:',
  '  - url: Orca-1.2.0.zip',
  `    sha512: ${NEW_SHA512}`,
  `    size: ${NEW_BYTES.length}`,
  'path: Orca-1.2.0.zip',
  `sha512: ${NEW_SHA512}`,
  "releaseDate: '2026-01-01T00:00:00.000Z'"
].join('\n')

type FakeRequestOptions = {
  hostname?: string
  path?: string
  headers?: Record<string, string>
}

class FakeRequest extends EventEmitter {
  aborted = false
  readonly options: FakeRequestOptions
  private readonly onEnd: (request: FakeRequest) => void

  constructor(options: FakeRequestOptions, onEnd: (request: FakeRequest) => void) {
    super()
    this.options = options
    this.onEnd = onEnd
  }

  abort(): void {
    this.aborted = true
  }

  end(): void {
    queueMicrotask(() => this.onEnd(this))
  }
}

type FakeResponse = PassThrough & {
  statusCode: number
  statusMessage: string
  headers: Record<string, string>
}

function makeResponse(
  statusCode: number,
  headers: Record<string, string> = {},
  statusMessage = ''
): FakeResponse {
  return Object.assign(new PassThrough(), { statusCode, statusMessage, headers })
}

type MacUpdater = EventEmitter & {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  disableDifferentialDownload: boolean
  httpExecutor: object
  logger: null
  setFeedURL: (options: object) => void
  checkForUpdates: () => Promise<unknown>
  downloadUpdate: (token?: InstanceType<typeof CancellationToken>) => Promise<unknown>
  closeServerIfExists: () => void
}
type ElectronUpdater = { MacUpdater: new (options: undefined, app: object) => MacUpdater }

let root: string
let updater: MacUpdater
let previousElectron: NodeJS.Module | undefined
let rangeHandler: (request: FakeRequest) => void
let fullDownloadRequests: number

function respondComplete(request: FakeRequest, body: Buffer, statusCode = 200): void {
  const response = makeResponse(statusCode, { 'content-length': String(body.length) })
  request.emit('response', response)
  response.end(body)
}

function handleFakeRequest(request: FakeRequest): void {
  const path = (request.options.path ?? '').split('?')[0]
  if (path.endsWith('.yml')) {
    respondComplete(request, Buffer.from(LATEST_MAC_YAML))
    return
  }
  if (path.endsWith('/Orca-1.2.0.zip.blockmap')) {
    respondComplete(request, NEW_BLOCKMAP)
    return
  }
  if (path.endsWith('/Orca-1.0.0.zip.blockmap')) {
    respondComplete(request, OLD_BLOCKMAP)
    return
  }
  if (path.endsWith('/Orca-1.2.0.zip')) {
    const range = request.options.headers?.range ?? request.options.headers?.Range
    if (range) {
      rangeHandler(request)
      return
    }
    fullDownloadRequests += 1
    respondComplete(request, NEW_BYTES)
    return
  }
  request.emit('error', new Error(`Unexpected request: ${request.options.hostname ?? ''}${path}`))
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'orca-diff-cancel-'))
  fullDownloadRequests = 0
  rangeHandler = (request) => respondComplete(request, NEW_BYTES.subarray(16, 32), 206)

  const cacheDir = join(root, 'cache')
  mkdirSync(cacheDir, { recursive: true })
  writeFileSync(join(cacheDir, 'update.zip'), OLD_BYTES)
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
      net: {
        request: (options: FakeRequestOptions) => new FakeRequest(options, handleFakeRequest)
      },
      session: {
        fromPartition: () => ({})
      }
    }
  })

  const library: ElectronUpdater = requireHere('electron-updater')
  updater = new library.MacUpdater(undefined, {
    version: '1.0.0',
    name: 'Orca',
    isPackaged: true,
    appUpdateConfigPath,
    userDataPath: root,
    baseCachePath: root,
    whenReady: async () => {}
  })
  updater.httpExecutor = new ElectronHttpExecutor()
  updater.logger = null
  updater.autoDownload = false
  updater.autoInstallOnAppQuit = false
  updater.disableDifferentialDownload = false
  updater.on('error', () => {})
  updater.on('download-progress', () => {})
  updater.setFeedURL({
    provider: 'generic',
    url: 'https://example.invalid',
    useMultipleRangeRequest: false
  })
  await updater.checkForUpdates()
})

afterEach(() => {
  updater?.closeServerIfExists()
  if (previousElectron) {
    requireHere.cache[electronId] = previousElectron
  } else {
    delete requireHere.cache[electronId]
  }
  rmSync(root, { recursive: true, force: true })
})

it('cancels a partial download stalled before headers, aborts the request, and allows a retry', async () => {
  let stalledRequest: FakeRequest | undefined
  const rangeStarted = new Promise<void>((resolve) => {
    rangeHandler = (request) => {
      stalledRequest = request
      resolve()
    }
  })

  const token = new CancellationToken()
  const download = updater.downloadUpdate(token)
  await rangeStarted
  token.cancel()

  await expect(download).rejects.toBeInstanceOf(CancellationError)
  expect(stalledRequest?.aborted).toBe(true)
  expect(fullDownloadRequests).toBe(0)

  // Once cancelled and settled, the next download attempt can run instead of waiting on a stuck promise.
  rangeHandler = (request) => respondComplete(request, NEW_BYTES.subarray(16, 32), 206)
  await updater.downloadUpdate(new CancellationToken())
  expect(readFileSync(join(root, 'cache', 'pending', 'Orca-1.2.0.zip'))).toEqual(NEW_BYTES)
})

it('cancels a partial download stalled mid-body without starting a full download', async () => {
  let stalledRequest: FakeRequest | undefined
  const chunkDelivered = new Promise<void>((resolve) => {
    rangeHandler = (request) => {
      stalledRequest = request
      const response = makeResponse(206, { 'content-length': '16' })
      request.emit('response', response)
      response.write(NEW_BYTES.subarray(16, 24), () => resolve())
    }
  })

  const token = new CancellationToken()
  const download = updater.downloadUpdate(token)
  await chunkDelivered
  token.cancel()

  await expect(download).rejects.toBeInstanceOf(CancellationError)
  expect(stalledRequest?.aborted).toBe(true)
  expect(fullDownloadRequests).toBe(0)
})

it('cancels a redirected partial range request and aborts the redirected request', async () => {
  let redirectedRequest: FakeRequest | undefined
  const redirectedStarted = new Promise<void>((resolve) => {
    rangeHandler = (request) => {
      if (request.options.hostname === 'example.invalid') {
        request.emit('redirect', 302, 'GET', 'https://cdn.example.invalid/Orca-1.2.0.zip')
        return
      }
      redirectedRequest = request
      resolve()
    }
  })

  const token = new CancellationToken()
  const download = updater.downloadUpdate(token)
  await redirectedStarted
  token.cancel()

  await expect(download).rejects.toBeInstanceOf(CancellationError)
  expect(redirectedRequest?.options.hostname).toBe('cdn.example.invalid')
  expect(redirectedRequest?.aborted).toBe(true)
  expect(fullDownloadRequests).toBe(0)
})

it('completes a healthy partial download with matching bytes', async () => {
  await updater.downloadUpdate(new CancellationToken())
  expect(fullDownloadRequests).toBe(0)
  expect(readFileSync(join(root, 'cache', 'pending', 'Orca-1.2.0.zip'))).toEqual(NEW_BYTES)
})

it('falls back to a full download on an ordinary partial download failure', async () => {
  rangeHandler = (request) => {
    const response = makeResponse(500, {}, 'Internal Server Error')
    request.emit('response', response)
    response.end()
  }

  await updater.downloadUpdate(new CancellationToken())
  expect(fullDownloadRequests).toBe(1)
  expect(readFileSync(join(root, 'cache', 'pending', 'Orca-1.2.0.zip'))).toEqual(NEW_BYTES)
})
