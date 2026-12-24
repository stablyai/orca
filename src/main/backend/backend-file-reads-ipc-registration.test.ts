import { MessageChannel, type MessagePort } from 'node:worker_threads'
import * as fsp from 'node:fs/promises'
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
  const stopErr = (t: string, d?: string | null) => {
    const h = hitDistro(t, d)
    if (h) {
      throw new actual.WslDistroStoppedError(h)
    }
  }
  return {
    ...actual,
    blockedWslDistroForPath: vi.fn(async (t: string, d?: string | null) => {
      const h = hitDistro(t, d)
      return h ? { distro: h, state: 'stopped' as const } : actual.blockedWslDistroForPath(t, d)
    }),
    assertWslUncPathRunning: vi.fn(
      async (t: string, d?: string) => (stopErr(t, d), actual.assertWslUncPathRunning(t, d))
    ),
    guardWslUncPathAccess: vi.fn(
      async <T>(t: string, fn: () => Promise<T>, o?: { wake?: boolean; wslDistro?: string }) => {
        if (o?.wake !== true) {
          stopErr(t, o?.wslDistro)
        }
        return actual.guardWslUncPathAccess(t, fn, o)
      }
    )
  }
})

import * as appEnv from '../../shared/app-lifecycle/app-environment'
import * as fsChannels from '../../shared/backend/backend-filesystem-ipc-channels'
import { BackendPortRpc, type BackendPort } from '../../shared/backend/backend-port-rpc'
import * as runtimeContract from '../../shared/backend/backend-runtime-contract'
import * as churnProbe from '../diagnostics/main-thread-churn-probe'
import * as localFileAccess from '../ipc/filesystem/access/local-file-access-resolution'
import { createFilesystemHandlerContext } from '../ipc/filesystem/filesystem-handler-context'
import { registerFilesystemReadAndSearchHandlersOn } from '../ipc/filesystem/reads/filesystem-read-ipc-registration'
import { getActiveLocalLogTailWatcherCount } from '../ipc/filesystem/reads/local-log-tail'
import { resetRendererReasksForTests } from '../ipc/preflight/wsl-renderer-reask-deferrals'
import { RENDERER_GONE_MESSAGE } from '../ipc/renderer-requests/renderer-lifetime-abort'
import { createSenderScopedRequestCancellations } from '../ipc/renderer-requests/sender-scoped-request-cancellation'
import * as mediaReader from '../media/backend-media-preview-reader'
import * as mediaServer from '../media/backend-media-preview-server'
import { grants, revokeGrant } from '../media/preview-grant-registry'
import * as persistence from '../persistence/persistence-test-harness'
import * as ripgrepTextSearch from '../ripgrep/bundled-ripgrep-text-search'
import { disposeWslDeferredRunningRecheck } from '../wsl/discovery/wsl-deferred-running-recheck'
import { hasWslDistroWorkDeferred } from '../wsl/discovery/wsl-distro-deferred-work'
import { createBackendCoreIpcHost, registerLazyBackendIpcGroup } from './backend-core-ipc-host'
import { registerBackendFilesystemIpcHandlers } from './backend-filesystem-ipc-registration'
import * as portHarness from './backend-filesystem-port-test-harness'

type ReadChannel = (typeof fsChannels.BACKEND_FILESYSTEM_READ_IPC_INVOKE_CHANNELS)[number]
const activeMediaCount = mediaServer.getActiveBackendMediaPreviewResponseCount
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
  const dir = await fsp.realpath(await fsp.mkdtemp(join(tmpdir(), prefix)))
  const repoDir = join(dir, 'repo')
  await fsp.mkdir(repoDir, { recursive: true })
  persistence.testState.dir = dir
  const store = persistence.createStore()
  store.addRepo(persistence.makeRepo({ id: prefix, path: repoDir }))
  const isSend = (ch: string): ch is runtimeContract.BackendCoreIpcHostSendChannel =>
    runtimeContract.BACKEND_CORE_IPC_HOST_SEND_CHANNELS.some((x) => x === ch)
  let sendPush!: portHarness.BackendFilesystemPortSetupContext['hostSend']
  let coreHost!: ReturnType<typeof createBackendCoreIpcHost>
  const pair = portHarness.connectBackendFilesystemPorts({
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
      const abort = new AbortController()
      const backend = new BackendPortRpc(
        wrapPort(port2),
        'media-be',
        (m, p, s) => (
          expect(m).toBe(mediaReader.BACKEND_RUNTIME_MEDIA_PREVIEW_METHOD),
          mediaServer.readBackendMediaPreviewRange(p, s, abort.signal)
        ),
        () => abort.abort()
      )
      media = { main: new BackendPortRpc(wrapPort(port1), 'media-main', async () => null), backend }
    }
    return mediaReader.handleBackendMediaPreviewRequest(new Request(url, init), (m, p, s) =>
      media!.main.call(m, p, s ?? new AbortController().signal)
    )
  }
  const invoke = (ch: ReadChannel, senderId: number, args: unknown[]) =>
    pair.invoke(ch, senderId, args)
  activeClose = async () => {
    media?.main.close()
    media?.backend.close()
    await pair.close()
    await persistence.closeTestStores()
    await fsp.rm(dir, { recursive: true, force: true })
  }
  return {
    ...pair,
    dir,
    repoDir,
    store,
    invoke,
    serveMedia,
    cleanupSenderNow: (id: number) => coreHost.cleanupSender(id),
    disconnectMedia: () => ((media?.main.close(), (media = null)), undefined),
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
  expect(fsChannels.BACKEND_FILESYSTEM_READ_IPC_INVOKE_CHANNELS).toHaveLength(20)
  expect(f.registered).toEqual(new Set(fsChannels.BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS))
  expect(
    ['fs:writeFile', 'fs:prepareDroppedPaths', 'fs:downloadFile', 'notebook:start'].some((c) =>
      f.registered.has(c)
    )
  ).toBe(false)

  const outsideDir = join(f.dir, 'outside')
  const mainFile = join(f.repoDir, 'src', 'hello.ts')
  await Promise.all([
    fsp.mkdir(join(f.repoDir, 'src'), { recursive: true }),
    fsp.mkdir(outsideDir, { recursive: true })
  ])
  await Promise.all([
    fsp.writeFile(mainFile, 'export const greeting = "hello backend"\n', 'utf8'),
    fsp.writeFile(join(outsideDir, 'secret.txt'), 'top-secret\n', 'utf8'),
    fsp.symlink(outsideDir, join(f.repoDir, 'escape-dir'), LINK_TYPE)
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

  for (const [ch, args] of [
    ['fs:readDir', [{ dirPath: f.repoDir }]],
    ['fs:readFile', [{ filePath: mainFile }]],
    ['fs:stat', [{ filePath: mainFile }]],
    ['fs:listFiles', [{ rootPath: f.repoDir, nameFilter: 'hello' }]],
    ['fs:search', [{ rootPath: f.repoDir, query: 'hello backend' }]]
  ] satisfies [ReadChannel, unknown[]][]) {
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
  await fsp.mkdir(outsideDir, { recursive: true })
  const [pngPath, pdfPath, mp4Path, mp4NextPath] = [
    'icon.png',
    'doc.pdf',
    'clip.mp4',
    'clip-next.mp4'
  ].map((n) => join(f.repoDir, n))
  const pdfBytes = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n', 'utf8')
  const mp4Bytes = Buffer.alloc(4 * 256 * 1024, 0x41).fill(0x42, 256 * 1024)
  await Promise.all([
    fsp.writeFile(pngPath, ONE_BY_ONE_PNG),
    fsp.writeFile(pdfPath, pdfBytes),
    fsp.writeFile(mp4Path, mp4Bytes),
    fsp.writeFile(mp4NextPath, Buffer.alloc(4 * 256 * 1024 + 17, 0x55))
  ])
  const startStream = async (url: string) => {
    const res = await f.serveMedia(url)
    expect(res.status).toBe(200)
    const reader = res.body!.getReader()
    const chunk = await reader.read()
    expect(chunk.done).toBe(false)
    return { reader, firstLen: chunk.value!.byteLength }
  }
  const [pngUrl, pdfUrl, mp4Url] = await Promise.all([
    f.mediaUrl(21, { filePath: pngPath, rangePreview: true }),
    f.mediaUrl(21, { filePath: pdfPath, rangePreview: true }),
    f.mediaUrl(21, { filePath: mp4Path })
  ])
  const authSpy = vi.spyOn(localFileAccess, 'resolveLocalFileRequestPath')
  const fullMp4Res = await f.serveMedia(mp4Url)
  expect(fullMp4Res.status).toBe(200)
  expect(Buffer.from(await fullMp4Res.arrayBuffer()).equals(mp4Bytes)).toBe(true)
  expect([authSpy.mock.calls.length, activeMediaCount()]).toEqual([1, 0])
  authSpy.mockRestore()

  // Cancel, link revoke (in-flight finishes like normal mode; new request 404s), window close, and disconnect leave 0 entries.
  const { reader: cancelReader } = await startStream(mp4Url)
  expect(activeMediaCount()).toBe(1)
  await cancelReader.cancel()
  expect(activeMediaCount()).toBe(0)

  const revokeUrl = await f.mediaUrl(23, { filePath: mp4Path })
  const { reader: revokeReader } = await startStream(revokeUrl)
  revokeGrant(new URL(revokeUrl).pathname.slice(1))
  expect((await f.serveMedia(revokeUrl)).status).toBe(404)
  let remaining = 0
  for (let n = await revokeReader.read(); !n.done; n = await revokeReader.read()) {
    remaining += n.value.byteLength
  }
  expect([remaining, activeMediaCount()]).toEqual([mp4Bytes.byteLength - 256 * 1024, 0])

  const responses = await Promise.all([
    f.serveMedia(pngUrl),
    f.serveMedia(mp4Url, { method: 'HEAD' }),
    f.serveMedia(mp4Url, { headers: { range: 'bytes=262144-262159' } }),
    f.serveMedia(mp4Url, { headers: { range: 'bytes=9999999-' } }),
    f.serveMedia(mp4Url, { method: 'POST' }),
    f.serveMedia('orca-media://file/forged-grant')
  ])
  const [pngRes, headRes, seekRes] = responses
  expect(responses.map((r) => r.status)).toEqual([200, 200, 206, 416, 405, 404])
  expect(Buffer.from(await pngRes.arrayBuffer()).equals(ONE_BY_ONE_PNG)).toBe(true)
  expect(headRes.headers.get('content-length')).toBe(String(mp4Bytes.byteLength))
  expect(seekRes.headers.get('content-range')).toBe(`bytes 262144-262159/${mp4Bytes.byteLength}`)
  expect(Buffer.from(await seekRes.arrayBuffer()).equals(Buffer.alloc(16, 0x42))).toBe(true)

  const pdfChunk = await f.invoke('fs:readPreviewRange', 21, [
    { url: pdfUrl, offset: 0, length: pdfBytes.byteLength }
  ])
  expect(pdfChunk instanceof Uint8Array && Buffer.from(pdfChunk).equals(pdfBytes)).toBe(true)
  const pdfRead = (id: number) =>
    f.invoke('fs:readPreviewRange', id, [{ url: pdfUrl, offset: 0, length: 8 }])
  await expect(pdfRead(22)).rejects.toThrow('Preview is no longer available')

  // Replacing a 4-chunk file with one atomic rename aborts remaining reads without splicing versions.
  const { reader, firstLen } = await startStream(mp4Url)
  expect(firstLen).toBe(256 * 1024)
  await fsp.rename(mp4NextPath, mp4Path)
  await expect(
    (async () => {
      for (let n = await reader.read(); !n.done; n = await reader.read()) {
        expect(n.value.includes(0x55)).toBe(false)
      }
    })()
  ).rejects.toThrow('Media file changed during playback')
  expect(activeMediaCount()).toBe(0)

  // Window close and main disconnect drop open backend response entries immediately.
  await startStream(mp4Url)
  expect(activeMediaCount()).toBe(1)
  await f.cleanupSender(21)
  expect(activeMediaCount()).toBe(0)

  const dcUrl = await f.mediaUrl(24, { filePath: mp4Path })
  await startStream(dcUrl)
  expect(activeMediaCount()).toBe(1)
  f.disconnectMedia()
  await vi.waitFor(() => expect(activeMediaCount()).toBe(0))

  // Swapping the granted folder to an escaping junction refuses the next range check.
  const subDir = join(f.repoDir, 'sub')
  const subVideo = join(subDir, 'inner.mp4')
  await fsp.mkdir(subDir, { recursive: true })
  await Promise.all([
    fsp.writeFile(subVideo, Buffer.alloc(64, 0x44)),
    fsp.writeFile(join(outsideDir, 'inner.mp4'), Buffer.alloc(64, 0x99))
  ])
  const subUrl = await f.mediaUrl(24, { filePath: subVideo })
  expect((await f.serveMedia(subUrl)).status).toBe(200)
  await fsp.rm(subDir, { recursive: true, force: true })
  await fsp.symlink(outsideDir, subDir, LINK_TYPE)
  expect((await f.serveMedia(subUrl)).status).toBe(404)

  // Removing the allowed folder refuses a second response for the still-valid link.
  const allowedRes = await f.serveMedia(dcUrl)
  expect(allowedRes.status).toBe(200)
  await allowedRes.body!.cancel()
  f.store.removeProjectForHost({ id: 'reads-media-', executionHostId: 'local' })
  expect((await f.serveMedia(dcUrl)).status).toBe(404)
  expect((await f.serveMedia(pngUrl)).status).toBe(404)
  await expect(pdfRead(21)).rejects.toThrow('Preview is no longer available')
  await f.cleanupSender(24)
  expect(activeMediaCount()).toBe(0)
})

it('refuses preview grants and discards converted temp images when the window reloads mid-await so later links still revoke on close', async () => {
  const f = await openBackend('reads-reload-revoke-')
  const mp4Path = join(f.repoDir, 'clip.mp4')
  const pngPath = join(f.repoDir, 'icon.png')
  await Promise.all([
    fsp.writeFile(mp4Path, Buffer.alloc(64, 0x41)),
    fsp.writeFile(pngPath, ONE_BY_ONE_PNG)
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
  const statuses = (urls: string[]) =>
    Promise.all(urls.map((u) => f.serveMedia(u).then((r) => r.status)))
  const later = await Promise.all([
    f.mediaUrl(21, { filePath: mp4Path }),
    f.mediaUrl(21, { filePath: pngPath, rangePreview: true })
  ])
  expect(await statuses(later)).toEqual([200, 200])
  await f.cleanupSender(21)
  expect(await statuses([oldVideoUrl, ...later])).toEqual([404, 404, 404])
  expect(grants.size).toBe(0)

  // A temp converted image whose window reloads mid-write is discarded instead of left on disk.
  const convTempDir = join(f.dir, 'conv-temp')
  await fsp.mkdir(convTempDir, { recursive: true })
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
  expect(await fsp.readdir(convTempDir)).toEqual([])
})

it('tails a followed local log file over real ports and releases watchers on stop, reload/close, and dispose', async () => {
  const f = await openBackend('reads-log-tail-')
  const logPath = join(f.repoDir, 'agent.log')
  await fsp.writeFile(logPath, 'line 1\n', 'utf8')
  const snap = asRecord(
    await f.invoke('fs:readFile', 31, [{ filePath: logPath, includeLocalLogMetadata: true }])
  )
  expect(snap.content).toBe('line 1\n')
  await f.invoke('fs:startLocalLogTail', 31, [{ filePath: logPath, subscriptionId: 'sub-1' }])
  expect(getActiveLocalLogTailWatcherCount()).toBe(1)

  await fsp.appendFile(logPath, 'line 2\n', 'utf8')
  const logPushes = () => f.hostPushes().filter((p) => p.channel === 'fs:localLogTailChanged')
  await vi.waitFor(() =>
    expect(
      logPushes().some((p) => p.senderId === 31 && asRecord(p.args[0]).subscriptionId === 'sub-1')
    ).toBe(true)
  )
  expect(logPushes().some((p) => p.senderId !== 31)).toBe(false)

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
  await fsp.writeFile(join(f.repoDir, 'a.txt'), 'needle\n', 'utf8')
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
  f.store.addRepo(persistence.makeRepo({ id: 'wsl-stopped', path: wslPath }))
  for (const [ch, args] of [
    ['fs:readDir', [{ dirPath: wslPath }]],
    ['fs:listFiles', [{ rootPath: wslPath }]],
    ['fs:search', [{ rootPath: wslPath, query: 'todo' }]]
  ] satisfies [ReadChannel, unknown[]][]) {
    await expect(f.invoke(ch, 51, args)).rejects.toThrow('is not running')
  }
  expect(spawnSpy).not.toHaveBeenCalled()
  await vi.waitFor(() => expect(hasWslDistroWorkDeferred(['renderer-reask:'])).toBe(true))
  expect(f.hostActions.filter((a) => a.op !== 'send')).toEqual([])
})
