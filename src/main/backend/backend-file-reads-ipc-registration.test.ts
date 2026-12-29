import { MessageChannel, type MessagePort } from 'node:worker_threads'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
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
vi.mock('../filesystem/watcher-process/parcel-watcher-process', () => ({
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
import type { BACKEND_FILESYSTEM_READ_IPC_INVOKE_CHANNELS } from '#shared/backend/backend-filesystem-ipc-channels'
import { BackendPortRpc, type BackendPort } from '#shared/backend/backend-port-rpc'
import {
  BACKEND_CORE_IPC_HOST_SEND_CHANNELS,
  type BackendCoreIpcHostSendChannel
} from '#shared/backend/backend-runtime-contract'
import * as localFileAccess from '../filesystem/access/local-file-access-resolution'
import { resetRendererReasksForTests } from '../ipc/preflight/wsl-renderer-reask-deferrals'
import {
  BACKEND_RUNTIME_MEDIA_PREVIEW_METHOD,
  handleBackendMediaPreviewRequest
} from '../media/backend-media-preview-reader'
import { readBackendMediaPreviewRange } from '../media/backend-media-preview-server'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../persistence/persistence-test-harness'
import { disposeWslDeferredRunningRecheck } from '../wsl/discovery/wsl-deferred-running-recheck'
import { createBackendCoreIpcHost } from './backend-core-ipc-host'
import { renameWithWindowsRetry } from '../filesystem/windows-rename-retry'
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
  await renameWithWindowsRetry(mp4NextPath, mp4Path)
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
