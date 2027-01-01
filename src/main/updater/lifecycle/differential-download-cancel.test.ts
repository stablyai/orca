import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import type * as FsModule from 'node:fs'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire, Module } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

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
const fsMod = updaterRequire('fs') as typeof FsModule
const fsExtra = updaterRequire('fs-extra') as { close: (fd: number) => Promise<void> }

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
  }
  end(): void {
    queueMicrotask(() => this.onEnd(this))
  }
}

let root: string
let updater: MacUpdater
let previousElectron: NodeJS.Module | undefined
let rangeHandler: (req: FakeRequest) => void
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
      respond(req, NEW_BYTES)
    }
    return
  }
  req.emit('error', new Error(`Unexpected request: ${req.options.hostname ?? ''}${path}`))
}

async function cancelStalledRange(
  onRange: (req: FakeRequest, ready: (active: FakeRequest) => void) => void
): Promise<FakeRequest> {
  let stalled!: FakeRequest
  const ready = new Promise<void>((resolve) => {
    rangeHandler = (req) =>
      onRange(req, (active) => {
        stalled = active
        resolve()
      })
  })
  const token = new CancellationToken()
  const download = updater.downloadUpdate(token)
  await ready
  token.cancel()
  await expect(download).rejects.toBeInstanceOf(CancellationError)
  expect(stalled.aborted).toBe(true)
  expect(fullDownloadRequests).toBe(0)
  return stalled
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'orca-diff-cancel-'))
  fullDownloadRequests = 0
  rangeHandler = (req) => respond(req, NEW_BYTES.subarray(16, 32), 206)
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

  const { MacUpdater: MacUpdaterCtor } = requireHere('electron-updater') as {
    MacUpdater: new (options: undefined, app: object) => MacUpdater
  }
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
  vi.restoreAllMocks()
  updater?.closeServerIfExists()
  if (previousElectron) {
    requireHere.cache[electronId] = previousElectron
  } else {
    delete requireHere.cache[electronId]
  }
  rmSync(root, { recursive: true, force: true })
})

it('cancels a partial download stalled before headers and allows a retry', async () => {
  await cancelStalledRange((req, ready) => ready(req))
  rangeHandler = (req) => respond(req, NEW_BYTES.subarray(16, 32), 206)
  await updater.downloadUpdate(new CancellationToken())
  expect(readFileSync(join(root, 'cache', 'pending', 'Orca-1.2.0.zip'))).toEqual(NEW_BYTES)
})

it('cancels a partial download stalled mid-body without falling back', async () => {
  await cancelStalledRange((req, ready) => {
    const res = makeResponse(206, { 'content-length': '16' })
    req.emit('response', res)
    res.write(NEW_BYTES.subarray(16, 24), () => ready(req))
  })
})

it('cancels a redirected range request and aborts the redirected target', async () => {
  const stalled = await cancelStalledRange((req, ready) => {
    if (req.options.hostname === 'example.invalid') {
      req.emit('redirect', 302, 'GET', 'https://cdn.example.invalid/Orca-1.2.0.zip')
      return
    }
    ready(req)
  })
  expect(stalled.options.hostname).toBe('cdn.example.invalid')
})

it('does not read the old file after close when cancelled during the pause after range 100', async () => {
  const checksums = Array.from({ length: 100 }, (_, i) => [`b${i}`, 'a']).flat()
  await setFixture(
    Buffer.from('A'),
    Buffer.from('BA'.repeat(100)),
    blockMap([1], ['a']),
    blockMap(Array<number>(200).fill(1), checksums)
  )
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

  const closedFds = new Set<number>()
  const pendingCloses: Promise<void>[] = []
  const readsAfterClose: number[] = []
  const origClose = fsExtra.close
  vi.spyOn(fsExtra, 'close').mockImplementation((fd: number) => {
    closedFds.add(fd)
    const closing = origClose.call(fsExtra, fd)
    pendingCloses.push(closing)
    return closing
  })
  const origCreateReadStream = fsMod.createReadStream
  vi.spyOn(fsMod, 'createReadStream').mockImplementation((...args) => {
    const opts = args[1]
    if (
      typeof opts === 'object' &&
      opts !== null &&
      typeof opts.fd === 'number' &&
      closedFds.has(opts.fd)
    ) {
      readsAfterClose.push(opts.fd)
    }
    return origCreateReadStream.apply(fsMod, args)
  })

  let ranges = 0
  const pauseEntered = new Promise<void>((resolve) => {
    rangeHandler = (req) => {
      const res = respond(req, Buffer.from('B'), 206)
      if (++ranges === 100) {
        res.once('end', () => queueMicrotask(resolve))
      }
    }
  })

  const token = new CancellationToken()
  const downloadError = updater.downloadUpdate(token).catch((error: unknown) => error)

  await pauseEntered
  expect(vi.getTimerCount()).toBe(1)
  token.cancel()
  token.dispose()
  await new Promise((resolve) => setImmediate(resolve))
  await Promise.all(pendingCloses)
  await vi.advanceTimersByTimeAsync(1000)

  expect(await downloadError).toBeInstanceOf(CancellationError)
  expect(readsAfterClose).toEqual([])
  expect(fullDownloadRequests).toBe(0)
})
