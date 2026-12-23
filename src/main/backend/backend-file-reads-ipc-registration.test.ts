import { MessageChannel, type MessagePort } from 'node:worker_threads'
import {
  appendFile,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  unlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as WslUncAccessGate from '../wsl/filesystem/wsl-unc-access-gate'

const { stoppedDistros } = vi.hoisted(() => ({ stoppedDistros: new Set<string>() }))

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
  const stoppedFor = (targetPath: string, wslDistro?: string | null): string | null => {
    const distro = wslDistro ?? /^\\\\wsl(?:\.localhost|\$)\\([^\\]+)/i.exec(targetPath)?.[1]
    return distro && stoppedDistros.has(distro.toLowerCase()) ? distro : null
  }
  return {
    ...actual,
    blockedWslDistroForPath: vi.fn(async (targetPath: string, wslDistro?: string | null) => {
      const distro = stoppedFor(targetPath, wslDistro)
      return distro
        ? { distro, state: 'stopped' as const }
        : actual.blockedWslDistroForPath(targetPath, wslDistro)
    }),
    assertWslUncPathRunning: vi.fn(async (targetPath: string, wslDistro?: string) => {
      const distro = stoppedFor(targetPath, wslDistro)
      if (distro) {
        throw new actual.WslDistroStoppedError(distro)
      }
      return actual.assertWslUncPathRunning(targetPath, wslDistro)
    }),
    guardWslUncPathAccess: vi.fn(
      async <T>(
        targetPath: string,
        access: () => Promise<T>,
        options?: { wake?: boolean; wslDistro?: string }
      ) => {
        const distro = stoppedFor(targetPath, options?.wslDistro)
        if (distro && options?.wake !== true) {
          throw new actual.WslDistroStoppedError(distro)
        }
        return actual.guardWslUncPathAccess(targetPath, access, options)
      }
    )
  }
})

import {
  BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS,
  BACKEND_FILESYSTEM_READ_IPC_INVOKE_CHANNELS
} from '../../shared/backend/backend-filesystem-ipc-channels'
import { BackendPortRpc, type BackendPort } from '../../shared/backend/backend-port-rpc'
import {
  BACKEND_CORE_IPC_HOST_SEND_CHANNELS,
  BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD,
  BACKEND_RUNTIME_CORE_IPC_HOST_METHOD,
  BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
  BackendRuntimeCleanupConnectionParamsSchema,
  BackendRuntimeCoreIpcHostParamsSchema,
  BackendRuntimeCoreIpcInvokeParamsSchema,
  type BackendCoreIpcHostSendChannel
} from '../../shared/backend/backend-runtime-contract'
import * as churnProbe from '../diagnostics/main-thread-churn-probe'
import { createFilesystemHandlerContext } from '../ipc/filesystem/filesystem-handler-context'
import { registerFilesystemReadAndSearchHandlersOn } from '../ipc/filesystem/reads/filesystem-read-ipc-registration'
import { getActiveLocalLogTailWatcherCount } from '../ipc/filesystem/reads/local-log-tail'
import * as listFilesModule from '../ipc/filesystem/search/filesystem-list-files'
import { resetRendererReasksForTests } from '../ipc/preflight/wsl-renderer-reask-deferrals'
import { createSenderScopedRequestCancellations } from '../ipc/renderer-requests/sender-scoped-request-cancellation'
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
import * as ripgrepTextSearch from '../ripgrep/bundled-ripgrep-text-search'
import { disposeWslDeferredRunningRecheck } from '../wsl/discovery/wsl-deferred-running-recheck'
import { hasWslDistroWorkDeferred } from '../wsl/discovery/wsl-distro-deferred-work'
import { createBackendCoreIpcHost, registerLazyBackendIpcGroup } from './backend-core-ipc-host'
import { registerBackendFilesystemIpcHandlers } from './backend-filesystem-ipc-registration'

type ReadChannel = (typeof BACKEND_FILESYSTEM_READ_IPC_INVOKE_CHANNELS)[number]

const ONE_BY_ONE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
)

const wrapPort = (port: MessagePort): BackendPort => ({
  postMessage: (msg) => port.postMessage(msg),
  onMessage: (fn) => (port.on('message', fn), () => port.off('message', fn)),
  onClose: (fn) => (port.on('close', fn), () => port.off('close', fn)),
  close: () => port.close()
})

function expectRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    throw new Error(`Expected object result, got ${typeof value}`)
  }
  return Object.fromEntries(Object.entries(value))
}

function expectStringField(value: unknown, field: string): string {
  const fieldValue = expectRecord(value)[field]
  if (typeof fieldValue !== 'string') {
    throw new Error(`Expected string field '${field}'`)
  }
  return fieldValue
}

function expectBytes(value: unknown): Uint8Array {
  if (!(value instanceof Uint8Array)) {
    throw new Error('Expected Uint8Array result')
  }
  return value
}

async function createRealPortReadBackend(prefix: string) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)))
  testState.dir = dir
  const store = createStore()
  const { port1, port2 } = new MessageChannel()
  const hostPushes: { senderId: number | null; channel: string; args: unknown[] }[] = []
  const hostActions: unknown[] = []
  const isAllowedSend = (ch: string): ch is BackendCoreIpcHostSendChannel =>
    BACKEND_CORE_IPC_HOST_SEND_CHANNELS.some((allowed) => allowed === ch)

  let backendRpc!: BackendPortRpc
  const coreIpcHost = createBackendCoreIpcHost({
    sendToRenderer: (senderId, channel, args) => {
      if (isAllowedSend(channel)) {
        void backendRpc
          .call(
            BACKEND_RUNTIME_CORE_IPC_HOST_METHOD,
            { op: 'send', senderId, channel, args },
            new AbortController().signal
          )
          .catch(() => {})
      }
    }
  })
  const registered = new Set<string>()
  const registrar = {
    ...coreIpcHost.registrar,
    handle: (ch: string, fn: Parameters<typeof coreIpcHost.registrar.handle>[1]) => {
      registered.add(ch)
      coreIpcHost.registrar.handle(ch, fn)
    }
  }
  const disposeFs = registerBackendFilesystemIpcHandlers({ registrar, store })
  backendRpc = new BackendPortRpc(wrapPort(port2), 'test-backend', async (method, params, sig) => {
    if (method === BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD) {
      return coreIpcHost.invoke(BackendRuntimeCoreIpcInvokeParamsSchema.parse(params), sig)
    }
    if (method === BACKEND_RUNTIME_MEDIA_PREVIEW_METHOD) {
      return readBackendMediaPreviewRange(params, sig)
    }
    if (method === BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD) {
      const { senderId } = BackendRuntimeCleanupConnectionParamsSchema.parse(params)
      if (senderId !== undefined) {
        coreIpcHost.cleanupSender(senderId)
      }
      return null
    }
    throw new Error(`Unexpected method: ${method}`)
  })
  const mainRpc = new BackendPortRpc(wrapPort(port1), 'test-main', async (method, params) => {
    expect(method).toBe(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD)
    const parsed = BackendRuntimeCoreIpcHostParamsSchema.parse(params)
    if (parsed.op === 'send') {
      hostPushes.push({ senderId: parsed.senderId, channel: parsed.channel, args: parsed.args })
    } else {
      hostActions.push(parsed)
    }
    return null
  })
  const callRuntimeControl = (method: string, params: unknown, signal?: AbortSignal) =>
    mainRpc.call(method, params, signal ?? new AbortController().signal)

  return {
    dir,
    store,
    registered,
    hostPushes,
    hostActions,
    callRuntimeControl,
    invoke: (channel: ReadChannel, senderId: number, args: unknown[]) =>
      callRuntimeControl(BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD, { channel, args, senderId }),
    cleanupSender: (senderId: number) =>
      callRuntimeControl(BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD, {
        connectionId: `desktop-renderer:${senderId}:1`,
        senderId
      }),
    disposeFs,
    async close() {
      await disposeFs()
      coreIpcHost.dispose()
      mainRpc.close()
      backendRpc.close()
      await closeTestStores()
      await rm(dir, { recursive: true, force: true })
    }
  }
}

function createDirectDefaultReadHandlers(store: ReturnType<typeof createStore>) {
  const host = createBackendCoreIpcHost()
  const channels = new Set<string>()
  const groups: string[][] = []
  const registrar = {
    handle: (ch: string, fn: Parameters<typeof host.registrar.handle>[1]) => {
      channels.add(ch)
      host.registrar.handle(ch, fn)
    }
  }
  const context = createFilesystemHandlerContext(
    store,
    undefined,
    createSenderScopedRequestCancellations(),
    createSenderScopedRequestCancellations()
  )
  registerFilesystemReadAndSearchHandlersOn(context, registrar, (chs, load) => {
    groups.push([...chs])
    registerLazyBackendIpcGroup(registrar, chs, load)
  })
  return {
    channels,
    groups,
    invoke: (channel: ReadChannel, args: unknown[]) =>
      host.invoke({ channel, args, senderId: 1 }, new AbortController().signal)
  }
}

beforeEach(() => stoppedDistros.clear())
afterEach(() => {
  resetRendererReasksForTests()
  disposeWslDeferredRunningRecheck()
  vi.restoreAllMocks()
})

it('serves reads, quick open, search, and outside-root/symlink refusals over real ports identically to normal mode', async () => {
  const fixture = await createRealPortReadBackend('backend-reads-parity-')
  try {
    expect(BACKEND_FILESYSTEM_READ_IPC_INVOKE_CHANNELS).toHaveLength(20)
    expect(fixture.registered).toEqual(new Set(BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS))
    for (const laterPr of [
      'fs:writeFile',
      'fs:uploadPathsToAgentSessionAttachments',
      'fs:prepareDroppedPaths',
      'fs:downloadFile',
      'notebook:start'
    ]) {
      expect(fixture.registered.has(laterPr)).toBe(false)
    }

    const repoDir = join(fixture.dir, 'repo')
    const outsideDir = join(fixture.dir, 'outside')
    await mkdir(join(repoDir, 'src'), { recursive: true })
    await mkdir(outsideDir, { recursive: true })
    const mainFile = join(repoDir, 'src', 'hello.ts')
    await writeFile(mainFile, 'export const greeting = "hello backend"\n', 'utf8')
    await writeFile(join(outsideDir, 'secret.txt'), 'top-secret\n', 'utf8')
    const escapeLink = join(repoDir, 'escape-dir')
    await symlink(outsideDir, escapeLink, process.platform === 'win32' ? 'junction' : 'dir')
    fixture.store.addRepo(makeRepo({ id: 'repo-1', path: repoDir }))

    const direct = createDirectDefaultReadHandlers(fixture.store)
    expect(direct.channels).toEqual(new Set(BACKEND_FILESYSTEM_READ_IPC_INVOKE_CHANNELS))
    expect(direct.groups).toHaveLength(4)

    const checks: [ReadChannel, unknown[]][] = [
      ['fs:readDir', [{ dirPath: repoDir }]],
      ['fs:readFile', [{ filePath: mainFile }]],
      ['fs:stat', [{ filePath: mainFile }]],
      ['fs:listFiles', [{ rootPath: repoDir, nameFilter: 'hello' }]],
      ['fs:search', [{ rootPath: repoDir, query: 'hello backend' }]]
    ]
    for (const [channel, args] of checks) {
      const [backendRes, defaultRes] = await Promise.all([
        fixture.invoke(channel, 11, args),
        direct.invoke(channel, args)
      ])
      expect(backendRes).toEqual(defaultRes)
    }
    expect(
      await fixture.invoke('fs:search', 11, [{ rootPath: repoDir, query: 'hello backend' }])
    ).toMatchObject({ totalMatches: 1 })

    const errMsg = (p: Promise<unknown>) => p.catch((e: Error) => e.message)
    for (const target of [join(outsideDir, 'secret.txt'), join(escapeLink, 'secret.txt')]) {
      const [bErr, dErr] = await Promise.all([
        errMsg(fixture.invoke('fs:readFile', 11, [{ filePath: target }])),
        errMsg(direct.invoke('fs:readFile', [{ filePath: target }]))
      ])
      expect(bErr).toBe(dErr)
      expect(bErr).toContain('Access denied')
    }
  } finally {
    await fixture.close()
  }
})

it('serves image, PDF, audio and video grants over backend control calls and refuses forged grants, escaping targets, and mid-playback replacement', async () => {
  const fixture = await createRealPortReadBackend('backend-reads-media-')
  try {
    const repoDir = join(fixture.dir, 'media-repo')
    const outsideDir = join(fixture.dir, 'outside-media')
    await mkdir(repoDir, { recursive: true })
    await mkdir(outsideDir, { recursive: true })
    fixture.store.addRepo(makeRepo({ id: 'media-1', path: repoDir }))

    const pngPath = join(repoDir, 'icon.png')
    const pdfPath = join(repoDir, 'doc.pdf')
    const mp3Path = join(repoDir, 'tone.mp3')
    const mp4Path = join(repoDir, 'clip.mp4')
    const pdfBytes = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n', 'utf8')
    const mp3Bytes = Buffer.alloc(64 * 1024, 0x33)
    const mp4Bytes = Buffer.alloc(320 * 1024, 0x41)
    mp4Bytes.fill(0x42, 256 * 1024)
    await Promise.all([
      writeFile(pngPath, ONE_BY_ONE_PNG),
      writeFile(pdfPath, pdfBytes),
      writeFile(mp3Path, mp3Bytes),
      writeFile(mp4Path, mp4Bytes)
    ])

    const pngUrl = expectStringField(
      await fixture.invoke('fs:readFile', 21, [{ filePath: pngPath, rangePreview: true }]),
      'mediaUrl'
    )
    const pdfUrl = expectStringField(
      await fixture.invoke('fs:readFile', 21, [{ filePath: pdfPath, rangePreview: true }]),
      'mediaUrl'
    )
    const mp3Url = expectStringField(
      await fixture.invoke('fs:readFile', 21, [{ filePath: mp3Path }]),
      'mediaUrl'
    )
    const mp4Url = expectStringField(
      await fixture.invoke('fs:readFile', 21, [{ filePath: mp4Path }]),
      'mediaUrl'
    )

    const serve = (url: string, init?: RequestInit) =>
      handleBackendMediaPreviewRequest(new Request(url, init), fixture.callRuntimeControl)

    const pngRes = await serve(pngUrl)
    expect(pngRes.status).toBe(200)
    expect(Buffer.from(await pngRes.arrayBuffer()).equals(ONE_BY_ONE_PNG)).toBe(true)

    const mp3Res = await serve(mp3Url)
    expect(mp3Res.status).toBe(200)
    expect(Buffer.from(await mp3Res.arrayBuffer()).equals(mp3Bytes)).toBe(true)

    const headRes = await serve(mp4Url, { method: 'HEAD' })
    expect(headRes.status).toBe(200)
    expect(headRes.headers.get('content-length')).toBe(String(mp4Bytes.byteLength))

    const seekRes = await serve(mp4Url, { headers: { range: 'bytes=262144-262159' } })
    expect(seekRes.status).toBe(206)
    expect(seekRes.headers.get('content-range')).toBe(`bytes 262144-262159/${mp4Bytes.byteLength}`)
    expect(Buffer.from(await seekRes.arrayBuffer()).equals(Buffer.alloc(16, 0x42))).toBe(true)

    expect((await serve(mp4Url, { headers: { range: 'bytes=9999999-' } })).status).toBe(416)
    expect((await serve(mp4Url, { method: 'POST' })).status).toBe(405)
    expect((await serve('orca-media://file/forged-grant')).status).toBe(404)

    const pdfChunk = expectBytes(
      await fixture.invoke('fs:readPreviewRange', 21, [
        { url: pdfUrl, offset: 0, length: pdfBytes.byteLength }
      ])
    )
    expect(Buffer.from(pdfChunk).equals(pdfBytes)).toBe(true)
    await expect(
      fixture.invoke('fs:readPreviewRange', 22, [{ url: pdfUrl, offset: 0, length: 8 }])
    ).rejects.toThrow('Preview is no longer available')

    // Replacing the file mid-stream aborts the response instead of splicing two versions.
    const streamRes = await serve(mp4Url)
    expect(streamRes.status).toBe(200)
    const reader = streamRes.body!.getReader()
    const firstChunk = await reader.read()
    expect(firstChunk.done).toBe(false)
    expect(firstChunk.value!.byteLength).toBe(256 * 1024)
    await unlink(mp4Path)
    await writeFile(mp4Path, Buffer.alloc(320 * 1024, 0x55))
    await expect(reader.read()).rejects.toThrow('Media file changed during playback')

    // Swapping the granted folder to an escaping junction refuses the next range check.
    const subDir = join(repoDir, 'sub')
    await mkdir(subDir, { recursive: true })
    const subVideo = join(subDir, 'inner.mp4')
    await writeFile(subVideo, Buffer.alloc(64, 0x44))
    await writeFile(join(outsideDir, 'inner.mp4'), Buffer.alloc(64, 0x99))
    const subUrl = expectStringField(
      await fixture.invoke('fs:readFile', 21, [{ filePath: subVideo }]),
      'mediaUrl'
    )
    expect((await serve(subUrl)).status).toBe(200)
    await rm(subDir, { recursive: true, force: true })
    await symlink(outsideDir, subDir, process.platform === 'win32' ? 'junction' : 'dir')
    expect((await serve(subUrl)).status).toBe(404)

    await fixture.cleanupSender(21)
    expect((await serve(pngUrl)).status).toBe(404)
    await expect(
      fixture.invoke('fs:readPreviewRange', 21, [{ url: pdfUrl, offset: 0, length: 8 }])
    ).rejects.toThrow('Preview is no longer available')
  } finally {
    await fixture.close()
  }
})

it('tails a followed local log file over real ports and releases watchers on stop, reload/close, and dispose', async () => {
  const fixture = await createRealPortReadBackend('backend-reads-log-tail-')
  try {
    const repoDir = join(fixture.dir, 'log-repo')
    await mkdir(repoDir, { recursive: true })
    const logPath = join(repoDir, 'agent.log')
    await writeFile(logPath, 'line 1\n', 'utf8')
    fixture.store.addRepo(makeRepo({ id: 'log-1', path: repoDir }))

    const snapshot = expectRecord(
      await fixture.invoke('fs:readFile', 31, [
        { filePath: logPath, includeLocalLogMetadata: true }
      ])
    )
    expect(snapshot.content).toBe('line 1\n')
    const fileIdentity = expectStringField(snapshot, 'fileIdentity')

    await fixture.invoke('fs:startLocalLogTail', 31, [
      { filePath: logPath, subscriptionId: 'sub-1' }
    ])
    expect(getActiveLocalLogTailWatcherCount()).toBe(1)

    await appendFile(logPath, 'line 2\n', 'utf8')
    await vi.waitFor(() => {
      expect(
        fixture.hostPushes.some(
          (push) =>
            push.channel === 'fs:localLogTailChanged' &&
            push.senderId === 31 &&
            expectRecord(push.args[0]).subscriptionId === 'sub-1'
        )
      ).toBe(true)
    })
    expect(
      fixture.hostPushes.some(
        (push) => push.channel === 'fs:localLogTailChanged' && push.senderId !== 31
      )
    ).toBe(false)

    const delta = expectRecord(
      await fixture.invoke('fs:readLocalLogTail', 31, [
        {
          filePath: logPath,
          fromByteOffset: Buffer.byteLength('line 1\n'),
          expectedIdentity: fileIdentity
        }
      ])
    )
    expect(delta.reset).toBe(false)
    expect(delta.hasMore).toBe(false)
    expect(Buffer.from(expectStringField(delta, 'contentBase64'), 'base64').toString('utf8')).toBe(
      'line 2\n'
    )

    await fixture.invoke('fs:stopLocalLogTail', 31, [{ subscriptionId: 'sub-1' }])
    expect(getActiveLocalLogTailWatcherCount()).toBe(0)

    await fixture.invoke('fs:startLocalLogTail', 31, [
      { filePath: logPath, subscriptionId: 'sub-2' }
    ])
    await fixture.cleanupSender(31)
    expect(getActiveLocalLogTailWatcherCount()).toBe(0)

    await fixture.invoke('fs:startLocalLogTail', 32, [
      { filePath: logPath, subscriptionId: 'sub-3' }
    ])
    await fixture.disposeFs()
    expect(getActiveLocalLogTailWatcherCount()).toBe(0)
  } finally {
    await fixture.close()
  }
})

it('aborts in-flight searches and file listings on explicit cancel, window reload/close, and dispose', async () => {
  const fixture = await createRealPortReadBackend('backend-reads-cancel-')
  try {
    const repoDir = join(fixture.dir, 'cancel-repo')
    await mkdir(repoDir, { recursive: true })
    await writeFile(join(repoDir, 'a.txt'), 'needle\n', 'utf8')
    fixture.store.addRepo(makeRepo({ id: 'cancel-1', path: repoDir }))

    const holdSearch = () => {
      const started = Promise.withResolvers<AbortSignal>()
      vi.spyOn(ripgrepTextSearch, 'runBundledRipgrepTextSearch').mockImplementationOnce(
        async (opts) => {
          started.resolve(opts.signal!)
          return new Promise((_, reject) =>
            opts.signal!.addEventListener(
              'abort',
              () => reject(Object.assign(new Error('Search aborted'), { name: 'AbortError' })),
              { once: true }
            )
          )
        }
      )
      return started.promise
    }
    const holdList = () => {
      const started = Promise.withResolvers<AbortSignal>()
      vi.spyOn(listFilesModule, 'listQuickOpenFiles').mockImplementationOnce(
        async (_root, _store, _exclude, signal) => {
          started.resolve(signal!)
          return new Promise((_, reject) =>
            signal!.addEventListener(
              'abort',
              () => reject(Object.assign(new Error('List aborted'), { name: 'AbortError' })),
              { once: true }
            )
          )
        }
      )
      return started.promise
    }

    const s1 = holdSearch()
    const p1 = expect(
      fixture.invoke('fs:search', 41, [{ rootPath: repoDir, query: 'needle', requestToken: 's1' }])
    ).rejects.toThrow('Search aborted')
    const sig1 = await s1
    await fixture.invoke('fs:cancelSearch', 41, [{ requestToken: 's1' }])
    await p1
    expect(sig1.aborted).toBe(true)

    const l1 = holdList()
    const lp1 = expect(
      fixture.invoke('fs:listFiles', 41, [{ rootPath: repoDir, requestToken: 'l1' }])
    ).rejects.toThrow('List aborted')
    const lsig1 = await l1
    await fixture.invoke('fs:cancelListFiles', 41, [{ requestToken: 'l1' }])
    await lp1
    expect(lsig1.aborted).toBe(true)

    const s2 = holdSearch()
    const l2 = holdList()
    const p2 = expect(
      fixture.invoke('fs:search', 42, [{ rootPath: repoDir, query: 'needle', requestToken: 's2' }])
    ).rejects.toThrow('Search aborted')
    const lp2 = expect(
      fixture.invoke('fs:listFiles', 42, [{ rootPath: repoDir, requestToken: 'l2' }])
    ).rejects.toThrow('List aborted')
    const [sig2, lsig2] = await Promise.all([s2, l2])
    await fixture.cleanupSender(42)
    await Promise.all([p2, lp2])
    expect(sig2.aborted).toBe(true)
    expect(lsig2.aborted).toBe(true)

    await fixture.disposeFs()
    await expect(fixture.invoke('fs:readDir', 42, [{ dirPath: repoDir }])).rejects.toThrow(
      'not registered'
    )
  } finally {
    await fixture.close()
  }
})

it('keeps a stopped WSL distro stopped on listing/search and arms the backend WSL wait without messaging main', async () => {
  const fixture = await createRealPortReadBackend('backend-reads-wsl-stopped-')
  try {
    stoppedDistros.add('orca-qa-stopped')
    const spawnSpy = vi.spyOn(churnProbe, 'recordSubprocessSpawn')
    const wslPath = '\\\\wsl.localhost\\orca-qa-stopped\\home\\qa\\repo'
    fixture.store.addRepo(makeRepo({ id: 'wsl-stopped', path: wslPath }))

    await expect(fixture.invoke('fs:readDir', 51, [{ dirPath: wslPath }])).rejects.toThrow(
      'is not running'
    )
    await expect(fixture.invoke('fs:listFiles', 51, [{ rootPath: wslPath }])).rejects.toThrow(
      'is not running'
    )
    await expect(
      fixture.invoke('fs:search', 51, [{ rootPath: wslPath, query: 'todo' }])
    ).rejects.toThrow('is not running')

    expect(spawnSpy).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(hasWslDistroWorkDeferred(['renderer-reask:'])).toBe(true))
    expect(fixture.hostActions).toEqual([])
  } finally {
    await fixture.close()
  }
})
