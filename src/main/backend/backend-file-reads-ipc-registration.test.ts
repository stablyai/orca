import { MessageChannel, type MessagePort } from 'node:worker_threads'
import {
  appendFile,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as WslUncAccessGate from '../wsl/filesystem/wsl-unc-access-gate'

const { stoppedDistros } = vi.hoisted(() => ({ stoppedDistros: new Set<string>() }))
const hitDistro = (target: string, distro?: string | null) => {
  const name = distro ?? /^\\\\wsl(?:\.localhost|\$)\\([^\\]+)/i.exec(target)?.[1]
  return name && stoppedDistros.has(name.toLowerCase()) ? name : null
}

vi.mock('electron', () => {
  throw new Error('Backend file read handlers loaded Electron')
})
vi.mock('../window/app-window-routing', () => {
  throw new Error('Backend file read handlers loaded desktop window routing')
})
vi.mock('../ipc/filesystem/watcher-process/parcel-watcher-process', () => ({
  disposeWatcherProcessAndWait: async () => {}
}))
vi.mock('../wsl/discovery/wsl-distro-registration-check', () => ({
  isWslDistroKnownUnregistered: vi.fn(async () => false),
  confirmUnregisteredWslDistro: vi.fn(async () => false)
}))
vi.mock('../wsl/filesystem/wsl-unc-access-gate', async (importOriginal) => {
  const actual = await importOriginal<typeof WslUncAccessGate>()
  const throwIfHit = (target: string, distro?: string | null) => {
    const hit = hitDistro(target, distro)
    if (hit) {
      throw new actual.WslDistroStoppedError(hit)
    }
  }
  return {
    ...actual,
    blockedWslDistroForPath: vi.fn(async (target: string, distro?: string | null) => {
      const hit = hitDistro(target, distro)
      return hit
        ? { distro: hit, state: 'stopped' as const }
        : actual.blockedWslDistroForPath(target, distro)
    }),
    assertWslUncPathRunning: vi.fn(async (target: string, distro?: string) => {
      throwIfHit(target, distro)
      return actual.assertWslUncPathRunning(target, distro)
    }),
    guardWslUncPathAccess: vi.fn(
      async <T>(
        target: string,
        fn: () => Promise<T>,
        opts?: { wake?: boolean; wslDistro?: string }
      ) => {
        if (opts?.wake !== true) {
          throwIfHit(target, opts?.wslDistro)
        }
        return actual.guardWslUncPathAccess(target, fn, opts)
      }
    )
  }
})

import * as appEnv from '../../shared/app-lifecycle/app-environment'
import {
  BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS,
  BACKEND_FILESYSTEM_READ_IPC_INVOKE_CHANNELS
} from '../../shared/backend/backend-filesystem-ipc-channels'
import { BackendPortRpc, type BackendPort } from '../../shared/backend/backend-port-rpc'
import {
  BACKEND_CORE_IPC_HOST_SEND_CHANNELS,
  type BackendCoreIpcHostSendChannel
} from '../../shared/backend/backend-runtime-contract'
import * as churnProbe from '../diagnostics/main-thread-churn-probe'
import * as localFileAccess from '../ipc/filesystem/access/local-file-access-resolution'
import { createFilesystemHandlerContext } from '../ipc/filesystem/filesystem-handler-context'
import { registerFilesystemReadAndSearchHandlersOn } from '../ipc/filesystem/reads/filesystem-read-ipc-registration'
import { getActiveLocalLogTailWatcherCount } from '../ipc/filesystem/reads/local-log-tail'
import { resetRendererReasksForTests } from '../ipc/preflight/wsl-renderer-reask-deferrals'
import { RENDERER_GONE_MESSAGE } from '../ipc/renderer-requests/renderer-lifetime-abort'
import { createSenderScopedRequestCancellations } from '../ipc/renderer-requests/sender-scoped-request-cancellation'
import {
  BACKEND_RUNTIME_MEDIA_PREVIEW_METHOD,
  handleBackendMediaPreviewRequest
} from '../media/backend-media-preview-reader'
import { readBackendMediaPreviewRange } from '../media/backend-media-preview-server'
import { grants } from '../media/preview-grant-registry'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../persistence/persistence-test-harness'
import * as ripgrepTextSearch from '../ripgrep/bundled-ripgrep-text-search'
import { disposeWslDeferredRunningRecheck } from '../wsl/discovery/wsl-deferred-running-recheck'
import { hasWslDistroWorkDeferred } from '../wsl/discovery/wsl-distro-deferred-work'
import { createBackendCoreIpcHost, registerLazyBackendIpcGroup } from './backend-core-ipc-host'
import { registerBackendFilesystemIpcHandlers } from './backend-filesystem-ipc-registration'
import {
  connectBackendFilesystemPorts,
  type BackendFilesystemPortSetupContext
} from './backend-filesystem-port-test-harness'

type ReadChannel = (typeof BACKEND_FILESYSTEM_READ_IPC_INVOKE_CHANNELS)[number]
const ONE_BY_ONE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
)
const MINIMAL_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
const LINK_TYPE = process.platform === 'win32' ? 'junction' : 'dir'

const asRecord = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null ? Object.fromEntries(Object.entries(v)) : {}
const asString = (v: unknown, field: string): string => String(asRecord(v)[field])
const wrapPort = (port: MessagePort): BackendPort => ({
  postMessage: (m) => port.postMessage(m),
  onMessage: (fn) => (port.on('message', fn), () => port.off('message', fn)),
  onClose: (fn) => (port.on('close', fn), () => port.off('close', fn)),
  close: () => port.close()
})

let activeClose: (() => Promise<void>) | null = null

async function openBackend(prefix: string) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)))
  const repoDir = join(dir, 'repo')
  await mkdir(repoDir, { recursive: true })
  testState.dir = dir
  const store = createStore()
  store.addRepo(makeRepo({ id: prefix, path: repoDir }))
  const isSend = (ch: string): ch is BackendCoreIpcHostSendChannel =>
    BACKEND_CORE_IPC_HOST_SEND_CHANNELS.some((x) => x === ch)
  let sendPush!: BackendFilesystemPortSetupContext['hostSend']
  let coreHost!: ReturnType<typeof createBackendCoreIpcHost>
  const pair = connectBackendFilesystemPorts({
    createHost: () =>
      (coreHost = createBackendCoreIpcHost({
        sendToRenderer: (id, ch, args) => {
          if (isSend(ch)) {
            void sendPush(id, ch, args).catch(() => {})
          }
        }
      })),
    registerHandlers: registerBackendFilesystemIpcHandlers,
    store,
    setup: ({ hostSend }) => ((sendPush = hostSend), undefined)
  })
  let media: { main: BackendPortRpc; backend: BackendPortRpc } | null = null
  const serveMedia = (url: string, init?: RequestInit) => {
    if (!media) {
      const { port1, port2 } = new MessageChannel()
      const backend = new BackendPortRpc(wrapPort(port2), 'media-be', (m, p, s) => {
        expect(m).toBe(BACKEND_RUNTIME_MEDIA_PREVIEW_METHOD)
        return readBackendMediaPreviewRange(p, s)
      })
      media = { main: new BackendPortRpc(wrapPort(port1), 'media-main', async () => null), backend }
    }
    const { main } = media
    return handleBackendMediaPreviewRequest(new Request(url, init), (m, p, s) =>
      main.call(m, p, s ?? new AbortController().signal)
    )
  }
  const invoke = (ch: ReadChannel, senderId: number, args: unknown[]) =>
    pair.invoke(ch, senderId, args)
  activeClose = async () => {
    media?.main.close()
    media?.backend.close()
    await pair.close()
    await closeTestStores()
    await rm(dir, { recursive: true, force: true })
  }
  return {
    ...pair,
    dir,
    repoDir,
    store,
    invoke,
    serveMedia,
    cleanupSenderNow: (id: number) => coreHost.cleanupSender(id),
    mediaUrl: async (id: number, args: Record<string, unknown>) =>
      asString(await invoke('fs:readFile', id, [args]), 'mediaUrl'),
    hostPushes: () => pair.hostActions.flatMap((a) => (a.op === 'send' ? [a] : []))
  }
}

beforeEach(() => stoppedDistros.clear())
afterEach(async () => {
  await activeClose?.()
  activeClose = null
  resetRendererReasksForTests()
  disposeWslDeferredRunningRecheck()
  vi.restoreAllMocks()
})

it('serves reads, quick open, search, and outside-root/symlink refusals over real ports identically to normal mode', async () => {
  const f = await openBackend('reads-parity-')
  expect(BACKEND_FILESYSTEM_READ_IPC_INVOKE_CHANNELS).toHaveLength(20)
  expect(f.registered).toEqual(new Set(BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS))
  expect(
    ['fs:writeFile', 'fs:prepareDroppedPaths', 'fs:downloadFile', 'notebook:start'].some((ch) =>
      f.registered.has(ch)
    )
  ).toBe(false)

  const outsideDir = join(f.dir, 'outside')
  const mainFile = join(f.repoDir, 'src', 'hello.ts')
  await Promise.all([
    mkdir(join(f.repoDir, 'src'), { recursive: true }),
    mkdir(outsideDir, { recursive: true })
  ])
  await Promise.all([
    writeFile(mainFile, 'export const greeting = "hello backend"\n', 'utf8'),
    writeFile(join(outsideDir, 'secret.txt'), 'top-secret\n', 'utf8'),
    symlink(outsideDir, join(f.repoDir, 'escape-dir'), LINK_TYPE)
  ])

  const directHost = createBackendCoreIpcHost()
  const ctx = createFilesystemHandlerContext(
    f.store,
    undefined,
    createSenderScopedRequestCancellations(),
    createSenderScopedRequestCancellations()
  )
  registerFilesystemReadAndSearchHandlersOn(ctx, directHost.registrar, (chs, load) =>
    registerLazyBackendIpcGroup(directHost.registrar, chs, load)
  )
  const directInvoke = (ch: ReadChannel, args: unknown[]) =>
    directHost.invoke({ channel: ch, args, senderId: 1 }, new AbortController().signal)

  const checks: [ReadChannel, unknown[]][] = [
    ['fs:readDir', [{ dirPath: f.repoDir }]],
    ['fs:readFile', [{ filePath: mainFile }]],
    ['fs:stat', [{ filePath: mainFile }]],
    ['fs:listFiles', [{ rootPath: f.repoDir, nameFilter: 'hello' }]],
    ['fs:search', [{ rootPath: f.repoDir, query: 'hello backend' }]]
  ]
  for (const [ch, args] of checks) {
    const [b, d] = await Promise.all([f.invoke(ch, 11, args), directInvoke(ch, args)])
    expect(b).toEqual(d)
    if (ch === 'fs:search') {
      expect(b).toMatchObject({ totalMatches: 1 })
    }
  }
  const errMsg = (p: Promise<unknown>) => p.catch((e: Error) => e.message)
  for (const target of [
    join(outsideDir, 'secret.txt'),
    join(f.repoDir, 'escape-dir', 'secret.txt')
  ]) {
    const [bErr, dErr] = await Promise.all([
      errMsg(f.invoke('fs:readFile', 11, [{ filePath: target }])),
      errMsg(directInvoke('fs:readFile', [{ filePath: target }]))
    ])
    expect(bErr).toBe(dErr)
    expect(bErr).toContain('Access denied')
  }
  directHost.dispose()
})

it('serves image, PDF, and video grants over backend control calls and refuses forged grants, escaping targets, and mid-playback replacement', async () => {
  const f = await openBackend('reads-media-')
  const outsideDir = join(f.dir, 'outside-media')
  await mkdir(outsideDir, { recursive: true })
  const [pngPath, pdfPath, mp4Path, mp4NextPath] = [
    'icon.png',
    'doc.pdf',
    'clip.mp4',
    'clip-next.mp4'
  ].map((name) => join(f.repoDir, name))
  const pdfBytes = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n', 'utf8')
  const mp4Bytes = Buffer.alloc(4 * 256 * 1024, 0x41).fill(0x42, 256 * 1024)
  await Promise.all([
    writeFile(pngPath, ONE_BY_ONE_PNG),
    writeFile(pdfPath, pdfBytes),
    writeFile(mp4Path, mp4Bytes),
    writeFile(mp4NextPath, Buffer.alloc(4 * 256 * 1024 + 17, 0x55))
  ])

  const [pngUrl, pdfUrl, mp4Url] = await Promise.all([
    f.mediaUrl(21, { filePath: pngPath, rangePreview: true }),
    f.mediaUrl(21, { filePath: pdfPath, rangePreview: true }),
    f.mediaUrl(21, { filePath: mp4Path })
  ])
  const authSpy = vi.spyOn(localFileAccess, 'resolveLocalFileRequestPath')
  const fullMp4Res = await f.serveMedia(mp4Url)
  expect(fullMp4Res.status).toBe(200)
  expect(Buffer.from(await fullMp4Res.arrayBuffer()).equals(mp4Bytes)).toBe(true)
  expect(authSpy).toHaveBeenCalledTimes(1)
  authSpy.mockRestore()

  const [pngRes, headRes, seekRes, oobRes, postRes, forgedRes] = await Promise.all([
    f.serveMedia(pngUrl),
    f.serveMedia(mp4Url, { method: 'HEAD' }),
    f.serveMedia(mp4Url, { headers: { range: 'bytes=262144-262159' } }),
    f.serveMedia(mp4Url, { headers: { range: 'bytes=9999999-' } }),
    f.serveMedia(mp4Url, { method: 'POST' }),
    f.serveMedia('orca-media://file/forged-grant')
  ])
  expect([
    pngRes.status,
    headRes.status,
    seekRes.status,
    oobRes.status,
    postRes.status,
    forgedRes.status
  ]).toEqual([200, 200, 206, 416, 405, 404])
  expect(Buffer.from(await pngRes.arrayBuffer()).equals(ONE_BY_ONE_PNG)).toBe(true)
  expect(headRes.headers.get('content-length')).toBe(String(mp4Bytes.byteLength))
  expect(seekRes.headers.get('content-range')).toBe(`bytes 262144-262159/${mp4Bytes.byteLength}`)
  expect(Buffer.from(await seekRes.arrayBuffer()).equals(Buffer.alloc(16, 0x42))).toBe(true)

  const pdfChunk = await f.invoke('fs:readPreviewRange', 21, [
    { url: pdfUrl, offset: 0, length: pdfBytes.byteLength }
  ])
  expect(pdfChunk instanceof Uint8Array && Buffer.from(pdfChunk).equals(pdfBytes)).toBe(true)
  await expect(
    f.invoke('fs:readPreviewRange', 22, [{ url: pdfUrl, offset: 0, length: 8 }])
  ).rejects.toThrow('Preview is no longer available')

  // Two responses on one link with an atomic replacement in between: the newer one streams the replacement while the older one ends as changed.
  const streamRes = await f.serveMedia(mp4Url)
  expect(streamRes.status).toBe(200)
  const reader = streamRes.body!.getReader()
  const first = await reader.read()
  expect(first.done).toBe(false)
  expect(first.value!.byteLength).toBe(256 * 1024)
  await rename(mp4NextPath, mp4Path)
  const newerRes = await f.serveMedia(mp4Url)
  expect(newerRes.status).toBe(200)
  await expect(
    (async () => {
      for (let next = await reader.read(); !next.done; next = await reader.read()) {
        expect(next.value.includes(0x55)).toBe(false)
      }
    })()
  ).rejects.toThrow('Media file changed during playback')
  const newerBytes = Buffer.from(await newerRes.arrayBuffer())
  expect(newerBytes.byteLength).toBe(4 * 256 * 1024 + 17)
  expect(newerBytes.every((b) => b === 0x55)).toBe(true)

  // Swapping the granted folder to an escaping junction refuses the next range check.
  const subDir = join(f.repoDir, 'sub')
  const subVideo = join(subDir, 'inner.mp4')
  await mkdir(subDir, { recursive: true })
  await Promise.all([
    writeFile(subVideo, Buffer.alloc(64, 0x44)),
    writeFile(join(outsideDir, 'inner.mp4'), Buffer.alloc(64, 0x99))
  ])
  const subUrl = await f.mediaUrl(21, { filePath: subVideo })
  expect((await f.serveMedia(subUrl)).status).toBe(200)
  await rm(subDir, { recursive: true, force: true })
  await symlink(outsideDir, subDir, LINK_TYPE)
  expect((await f.serveMedia(subUrl)).status).toBe(404)

  // Removing the allowed folder refuses a new request for a still-valid link.
  f.store.removeProjectForHost({ id: 'reads-media-', executionHostId: 'local' })
  expect((await f.serveMedia(mp4Url)).status).toBe(404)

  await f.cleanupSender(21)
  expect((await f.serveMedia(pngUrl)).status).toBe(404)
  await expect(
    f.invoke('fs:readPreviewRange', 21, [{ url: pdfUrl, offset: 0, length: 8 }])
  ).rejects.toThrow('Preview is no longer available')
})

it('refuses preview grants and discards converted temp images when the window reloads mid-await so later links still revoke on close', async () => {
  const f = await openBackend('reads-reload-revoke-')
  const mp4Path = join(f.repoDir, 'clip.mp4')
  const pngPath = join(f.repoDir, 'icon.png')
  await Promise.all([
    writeFile(mp4Path, Buffer.alloc(64, 0x41)),
    writeFile(pngPath, ONE_BY_ONE_PNG)
  ])

  const oldVideoUrl = await f.mediaUrl(21, { filePath: mp4Path })
  expect((await f.serveMedia(oldVideoUrl)).status).toBe(200)

  const realResolve = localFileAccess.resolveLocalFileRequestPath
  for (const args of [{ filePath: mp4Path }, { filePath: pngPath, rangePreview: true }]) {
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    vi.spyOn(localFileAccess, 'resolveLocalFileRequestPath').mockImplementationOnce(
      async (...a) => {
        started.resolve()
        await release.promise
        return realResolve(...a)
      }
    )
    const pending = f.invoke('fs:readFile', 21, [args])
    await started.promise
    await f.cleanupSender(21)
    release.resolve()
    await expect(pending).rejects.toThrow(RENDERER_GONE_MESSAGE)
  }

  const [laterVideoUrl, laterImageUrl] = await Promise.all([
    f.mediaUrl(21, { filePath: mp4Path }),
    f.mediaUrl(21, { filePath: pngPath, rangePreview: true })
  ])
  expect(
    await Promise.all([f.serveMedia(laterVideoUrl), f.serveMedia(laterImageUrl)]).then((r) =>
      r.map((x) => x.status)
    )
  ).toEqual([200, 200])

  await f.cleanupSender(21)
  expect(
    await Promise.all(
      [oldVideoUrl, laterVideoUrl, laterImageUrl].map((u) => f.serveMedia(u).then((r) => r.status))
    )
  ).toEqual([404, 404, 404])
  expect(grants.size).toBe(0)

  // A temp converted image whose window reloads mid-write is discarded instead of left on disk.
  const convTempDir = join(f.dir, 'conv-temp')
  await mkdir(convTempDir, { recursive: true })
  const realEnv = appEnv.getAppEnvironment()
  vi.spyOn(appEnv, 'getAppEnvironment').mockReturnValue({
    ...realEnv,
    getPath: (name) =>
      name === 'temp' ? (f.cleanupSenderNow(21), convTempDir) : realEnv.getPath(name)
  })
  await expect(
    f.invoke('fs:saveConvertedImage', 21, [
      { name: 'photo.heic', bytes: MINIMAL_JPEG, destination: 'temp' }
    ])
  ).rejects.toThrow(RENDERER_GONE_MESSAGE)
  expect(await readdir(convTempDir)).toEqual([])
})

it('tails a followed local log file over real ports and releases watchers on stop, reload/close, and dispose', async () => {
  const f = await openBackend('reads-log-tail-')
  const logPath = join(f.repoDir, 'agent.log')
  await writeFile(logPath, 'line 1\n', 'utf8')
  const snap = asRecord(
    await f.invoke('fs:readFile', 31, [{ filePath: logPath, includeLocalLogMetadata: true }])
  )
  expect(snap.content).toBe('line 1\n')
  await f.invoke('fs:startLocalLogTail', 31, [{ filePath: logPath, subscriptionId: 'sub-1' }])
  expect(getActiveLocalLogTailWatcherCount()).toBe(1)

  await appendFile(logPath, 'line 2\n', 'utf8')
  await vi.waitFor(() =>
    expect(
      f
        .hostPushes()
        .some(
          (p) =>
            p.channel === 'fs:localLogTailChanged' &&
            p.senderId === 31 &&
            asRecord(p.args[0]).subscriptionId === 'sub-1'
        )
    ).toBe(true)
  )
  expect(
    f.hostPushes().some((p) => p.channel === 'fs:localLogTailChanged' && p.senderId !== 31)
  ).toBe(false)

  const delta = asRecord(
    await f.invoke('fs:readLocalLogTail', 31, [
      { filePath: logPath, fromByteOffset: 7, expectedIdentity: asString(snap, 'fileIdentity') }
    ])
  )
  expect(delta).toMatchObject({ reset: false, hasMore: false })
  expect(Buffer.from(asString(delta, 'contentBase64'), 'base64').toString('utf8')).toBe('line 2\n')

  await f.invoke('fs:stopLocalLogTail', 31, [{ subscriptionId: 'sub-1' }])
  expect(getActiveLocalLogTailWatcherCount()).toBe(0)
  for (const [id, sub, teardown] of [
    [31, 'sub-2', () => f.cleanupSender(31)],
    [32, 'sub-3', () => f.disposeFs()]
  ] as const) {
    await f.invoke('fs:startLocalLogTail', id, [{ filePath: logPath, subscriptionId: sub }])
    await teardown()
    expect(getActiveLocalLogTailWatcherCount()).toBe(0)
  }
})

it('aborts in-flight backend search on port sender cleanup and unregisters on dispose', async () => {
  const f = await openBackend('reads-cancel-')
  await writeFile(join(f.repoDir, 'a.txt'), 'needle\n', 'utf8')
  const started = Promise.withResolvers<AbortSignal>()
  vi.spyOn(ripgrepTextSearch, 'runBundledRipgrepTextSearch').mockImplementationOnce(
    async ({ signal }) => {
      started.resolve(signal!)
      return new Promise((_, reject) =>
        signal!.addEventListener(
          'abort',
          () => reject(Object.assign(new Error('Search aborted'), { name: 'AbortError' })),
          { once: true }
        )
      )
    }
  )
  const done = expect(
    f.invoke('fs:search', 42, [{ rootPath: f.repoDir, query: 'needle', requestToken: 's2' }])
  ).rejects.toThrow('Search aborted')
  const sig = await started.promise
  await f.cleanupSender(42)
  await done
  expect(sig.aborted).toBe(true)

  await f.disposeFs()
  await expect(f.invoke('fs:readDir', 42, [{ dirPath: f.repoDir }])).rejects.toThrow(
    'not registered'
  )
})

it('keeps a stopped WSL distro stopped on listing/search and arms the backend WSL wait without messaging main', async () => {
  const f = await openBackend('reads-wsl-stopped-')
  stoppedDistros.add('orca-qa-stopped')
  const spawnSpy = vi.spyOn(churnProbe, 'recordSubprocessSpawn')
  const wslPath = '\\\\wsl.localhost\\orca-qa-stopped\\home\\qa\\repo'
  f.store.addRepo(makeRepo({ id: 'wsl-stopped', path: wslPath }))

  const wslChecks: [ReadChannel, unknown[]][] = [
    ['fs:readDir', [{ dirPath: wslPath }]],
    ['fs:listFiles', [{ rootPath: wslPath }]],
    ['fs:search', [{ rootPath: wslPath, query: 'todo' }]]
  ]
  for (const [ch, args] of wslChecks) {
    await expect(f.invoke(ch, 51, args)).rejects.toThrow('is not running')
  }
  expect(spawnSpy).not.toHaveBeenCalled()
  await vi.waitFor(() => expect(hasWslDistroWorkDeferred(['renderer-reask:'])).toBe(true))
  expect(f.hostActions.filter((a) => a.op !== 'send')).toEqual([])
})
