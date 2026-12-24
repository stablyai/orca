import { MessageChannel, type MessagePort } from 'node:worker_threads'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type {
  WatcherProcessCallback,
  WatcherProcessHooks
} from '../ipc/filesystem/watcher-process/parcel-watcher-process-subscription'

type StubWatch = {
  dir: string
  mode: string
  callback: WatcherProcessCallback
  unsubscribe: ReturnType<typeof vi.fn>
}

const { watches, disposeWatcherProcessAndWaitMock } = vi.hoisted(
  (): { watches: StubWatch[]; disposeWatcherProcessAndWaitMock: ReturnType<typeof vi.fn> } => ({
    watches: [],
    disposeWatcherProcessAndWaitMock: vi.fn(async () => {})
  })
)

vi.mock('electron', () => {
  throw new Error('Backend filesystem watchers loaded Electron')
})
vi.mock('../window/app-window-routing', () => {
  throw new Error('Backend filesystem watchers loaded desktop window routing')
})
vi.mock('../ipc/filesystem/watcher-process/parcel-watcher-process', () => ({
  subscribeViaWatcherProcess: vi.fn(
    async (
      dir: string,
      callback: WatcherProcessCallback,
      options: { mode?: string } | undefined,
      _hooks: WatcherProcessHooks = {}
    ) => {
      const unsubscribe = vi.fn(async () => {})
      watches.push({ dir, mode: options?.mode ?? 'dir', callback, unsubscribe })
      return { unsubscribe }
    }
  ),
  disposeWatcherProcess: vi.fn(),
  disposeWatcherProcessAndWait: disposeWatcherProcessAndWaitMock,
  setSharedWatcherDeliveryStallListener: vi.fn()
}))

import {
  BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD,
  BackendRuntimeControlNotifyParamsSchema
} from '../../shared/backend/backend-control-lane'
import { BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS } from '../../shared/backend/backend-filesystem-ipc-channels'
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
import { anyWindowVisible } from '../host/full-window-broadcast-port'
import * as statusRead from '../git/source-control/status/status-read'
import { startCrashFuseResync } from '../ipc/filesystem/watchers/filesystem-watcher-crash-fuse-resync'
import { getFileWatchCount } from '../ipc/filesystem/watchers/filesystem-file-watch-entry'
import { watcherLifecycleState } from '../ipc/filesystem/watchers/filesystem-watcher-lifecycle-state'
import { rewatchLocalRootAfterRemount } from '../ipc/filesystem/watchers/filesystem-watcher-local-subscription'
import { syncWorktreeBaseDirectoryWatchers } from '../ipc/worktrees/creation/worktree-base-directory-watcher'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../persistence/persistence-test-harness'
import { AutomationService } from '../automations/automation-service'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { StatsCollector } from '../stats/collector'
import { getWorktreeWatcherRemoval } from '../workspaces/removal/worktree-watcher-removal'
import { registerBackendCatalogIpcHandlers } from './backend-catalog-ipc-registration'
import { createBackendCoreIpcHost } from './backend-core-ipc-host'
import { registerBackendFilesystemIpcHandlers } from './backend-filesystem-ipc-registration'
import { registerBackendIpcRows } from './backend-ipc-rows'
import { BackendServiceLifetime } from './service-composition'

const wrapPort = (port: MessagePort): BackendPort => ({
  postMessage: (msg) => port.postMessage(msg),
  onMessage: (fn) => (port.on('message', fn), () => port.off('message', fn)),
  onClose: (fn) => (port.on('close', fn), () => port.off('close', fn)),
  close: () => port.close()
})

function stubLaunch(background: boolean): void {
  vi.stubEnv('ORCA_BACKGROUND_LAUNCH', background ? '1' : '')
  vi.stubEnv('ORCA_ORCAD_SIDECAR', '')
  vi.stubEnv('ORCA_E2E_HEADLESS', '')
  vi.stubEnv('ORCA_E2E_HEADFUL', '')
}

async function createRealPortBackend(prefix: string, withCatalog = false) {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  testState.dir = dir
  const store = createStore()
  const runtime = new OrcaRuntimeService(store)
  const hostPushes: { senderId: number | null; channel: string; args: unknown[] }[] = []
  const hostActions: unknown[] = []
  const { port1, port2 } = new MessageChannel()

  const isAllowedSend = (ch: string): ch is BackendCoreIpcHostSendChannel =>
    BACKEND_CORE_IPC_HOST_SEND_CHANNELS.some((allowed) => allowed === ch)

  let backendRpc: BackendPortRpc
  const hostSend = async (
    senderId: number | null,
    channel: BackendCoreIpcHostSendChannel,
    args: unknown[]
  ): Promise<void> => {
    await backendRpc
      .call(
        BACKEND_RUNTIME_CORE_IPC_HOST_METHOD,
        { op: 'send', senderId, channel, args },
        new AbortController().signal
      )
      .catch(() => {})
  }

  const coreIpcHost = createBackendCoreIpcHost({
    sendToRenderer: (senderId, channel, args) => {
      if (isAllowedSend(channel)) {
        void hostSend(senderId, channel, args)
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
  const disposeCatalog = withCatalog
    ? registerBackendCatalogIpcHandlers({
        registrar: coreIpcHost.registrar,
        store,
        runtime,
        userDataPath: dir,
        hostSend
      })
    : undefined

  backendRpc = new BackendPortRpc(
    wrapPort(port2),
    'test-backend',
    async (method, params, signal) => {
      if (method === BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD) {
        return coreIpcHost.invoke(BackendRuntimeCoreIpcInvokeParamsSchema.parse(params), signal)
      }
      if (method === BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD) {
        coreIpcHost.notify(BackendRuntimeControlNotifyParamsSchema.parse(params))
        return null
      }
      if (method === BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD) {
        const { senderId } = BackendRuntimeCleanupConnectionParamsSchema.parse(params)
        if (senderId !== undefined) {
          coreIpcHost.cleanupSender(senderId)
        }
        return null
      }
      throw new Error(`Unexpected method: ${method}`)
    },
    () => {}
  )
  const mainRpc = new BackendPortRpc(
    wrapPort(port1),
    'test-main',
    async (method, params) => {
      expect(method).toBe(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD)
      const parsed = BackendRuntimeCoreIpcHostParamsSchema.parse(params)
      if (parsed.op === 'send') {
        hostPushes.push({ senderId: parsed.senderId, channel: parsed.channel, args: parsed.args })
      } else {
        hostActions.push(parsed)
      }
      return null
    },
    () => {}
  )
  const call = (method: string, params: unknown) =>
    mainRpc.call(method, params, new AbortController().signal)

  return {
    dir,
    store,
    registered,
    coreIpcHost,
    hostPushes,
    hostActions,
    invoke: (
      channel: (typeof BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS)[number],
      senderId: number,
      args: unknown[]
    ) => call(BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD, { channel, args, senderId }),
    notifyVisibility: (live: boolean, visible: boolean, focused = false) =>
      call(BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD, {
        channel: 'window:visibility',
        senderId: 0,
        args: [{ live, visible, focused, battery: false, windows: [] }]
      }),
    cleanupSender: (senderId: number) =>
      call(BACKEND_RUNTIME_CLEANUP_CONNECTION_METHOD, {
        connectionId: `desktop-renderer:${senderId}:1`,
        senderId
      }),
    disposeFs,
    async close() {
      await Promise.allSettled([disposeCatalog?.(), disposeFs()])
      coreIpcHost.dispose()
      mainRpc.close()
      backendRpc.close()
      await closeTestStores()
      await rm(dir, { recursive: true, force: true })
    }
  }
}

beforeEach(() => {
  watches.length = 0
  disposeWatcherProcessAndWaitMock.mockClear()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

it('routes folder and file change pushes over real ports only to watching windows', async () => {
  const fixture = await createRealPortBackend('backend-fs-two-win-')
  try {
    expect(fixture.registered).toEqual(new Set(BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS))
    for (const laterPr of ['fs:readFile', 'fs:writeFile', 'notebook:start']) {
      expect(fixture.registered.has(laterPr)).toBe(false)
    }

    const repoDir = join(fixture.dir, 'repo-a')
    await mkdir(repoDir, { recursive: true })
    const filePath = join(repoDir, 'notes.txt')
    await writeFile(filePath, 'v1', 'utf8')
    fixture.store.addRepo(makeRepo({ id: 'repo-a', path: repoDir }))

    for (const [senderId, fileWatchId] of [
      [101, 'w1'],
      [102, 'w2']
    ] as const) {
      expect(await fixture.invoke('fs:watchWorktree', senderId, [{ worktreePath: repoDir }])).toBe(
        'watching'
      )
      expect(
        await fixture.invoke('fs:watchFile', senderId, [{ id: fileWatchId, filePath }])
      ).toMatchObject({ status: 'watching' })
    }
    const dirWatch = watches.find((w) => w.mode === 'dir')!
    const fileWatch = watches.find((w) => w.mode === 'file')!

    fixture.hostPushes.length = 0
    await writeFile(filePath, 'v2-updated', 'utf8')
    dirWatch.callback(null, [{ type: 'update', path: filePath }])
    fileWatch.callback(null, [{ type: 'update', path: filePath }])

    await vi.waitFor(() => {
      const sendersOf = (ch: string) =>
        fixture.hostPushes
          .filter((p) => p.channel === ch)
          .map((p) => p.senderId)
          .sort()
      expect(sendersOf('fs:changed')).toEqual([101, 102])
      expect(sendersOf('fs:fileChanged')).toEqual([101, 102])
    })
    expect(fixture.hostPushes.some((p) => p.senderId === 103 || p.senderId === null)).toBe(false)

    await fixture.invoke('fs:unwatchWorktree', 101, [{ worktreePath: repoDir }])
    await fixture.invoke('fs:unwatchFile', 101, ['w1'])
    fixture.hostPushes.length = 0
    await writeFile(filePath, 'v3-only-win2', 'utf8')
    dirWatch.callback(null, [{ type: 'update', path: filePath }])
    fileWatch.callback(null, [{ type: 'update', path: filePath }])

    await vi.waitFor(() => {
      expect(
        fixture.hostPushes.filter((p) => p.channel === 'fs:changed').map((p) => p.senderId)
      ).toEqual([102])
      expect(
        fixture.hostPushes.filter((p) => p.channel === 'fs:fileChanged').map((p) => p.senderId)
      ).toEqual([102])
    })
    await fixture.invoke('fs:unwatchFile', 102, ['w2'])
    expect(getFileWatchCount()).toBe(0)
  } finally {
    await fixture.close()
  }
})

it('releases watches before workspace removal, restores on failure, and re-watches remounts directly without rewatchMountedPaths', async () => {
  const fixture = await createRealPortBackend('backend-fs-removal-')
  try {
    expect(
      BackendRuntimeCoreIpcHostParamsSchema.safeParse({
        op: 'rewatchMountedPaths',
        paths: [fixture.dir]
      }).success
    ).toBe(false)

    const repoDir = join(fixture.dir, 'removable')
    await mkdir(repoDir, { recursive: true })
    expect(await fixture.invoke('fs:watchWorktree', 201, [{ worktreePath: repoDir }])).toBe(
      'watching'
    )
    const firstWatch = watches[0]!
    await getWorktreeWatcherRemoval().closeLocal(repoDir)
    expect(watcherLifecycleState.watchedRoots.size).toBe(0)
    expect(firstWatch.unsubscribe).toHaveBeenCalledTimes(1)

    fixture.hostPushes.length = 0
    await getWorktreeWatcherRemoval().restoreLocal(repoDir)
    expect(watcherLifecycleState.watchedRoots.size).toBe(1)
    await vi.waitFor(() => {
      expect(fixture.hostPushes).toContainEqual({
        senderId: 201,
        channel: 'fs:changed',
        args: [
          {
            worktreePath: repoDir,
            events: [{ kind: 'overflow', absolutePath: repoDir }],
            resync: true
          }
        ]
      })
    })

    const beforeRemount = watches.length
    await rewatchLocalRootAfterRemount(repoDir)
    await vi.waitFor(() => expect(watches.length).toBe(beforeRemount + 1))
    expect(fixture.hostActions).toEqual([])

    await getWorktreeWatcherRemoval().closeLocal(repoDir)
    getWorktreeWatcherRemoval().forgetLocal(repoDir)
    expect(watcherLifecycleState.suspendedLocalWatcherListeners.size).toBe(0)
  } finally {
    await fixture.close()
  }
})

it('cleans up folder and file watches across reloads and terminates the helper alongside root teardown on exit', async () => {
  const fixture = await createRealPortBackend('backend-fs-reload-')
  try {
    const repoDir = join(fixture.dir, 'reload-repo')
    await mkdir(repoDir, { recursive: true })
    const filePath = join(repoDir, 'open.ts')
    await writeFile(filePath, 'export const n = 1\n', 'utf8')
    fixture.store.addRepo(makeRepo({ id: 'reload-repo', path: repoDir }))

    for (let cycle = 0; cycle < 10; cycle += 1) {
      expect(await fixture.invoke('fs:watchWorktree', 301, [{ worktreePath: repoDir }])).toBe(
        'watching'
      )
      expect(
        await fixture.invoke('fs:watchFile', 301, [{ id: `f-${cycle}`, filePath }])
      ).toMatchObject({ status: 'watching' })
      await fixture.cleanupSender(301)
      expect(watcherLifecycleState.watchedRoots.size).toBe(0)
      expect(watcherLifecycleState.senderLifetimes.size).toBe(0)
      expect(getFileWatchCount()).toBe(0)
      expect(fixture.coreIpcHost.syntheticSenderCount()).toBe(0)
    }

    expect(await fixture.invoke('fs:watchWorktree', 302, [{ worktreePath: repoDir }])).toBe(
      'watching'
    )
    // Helper termination must start before awaiting root unsubscribes so a stalled helper cannot hang shutdown.
    let helperTerminationStarted = false
    let helperStartedBeforeUnsubscribe: boolean | undefined
    disposeWatcherProcessAndWaitMock.mockImplementationOnce(async () => {
      helperTerminationStarted = true
    })
    watches.at(-1)!.unsubscribe.mockImplementationOnce(async () => {
      helperStartedBeforeUnsubscribe = helperTerminationStarted
    })
    await fixture.disposeFs()
    expect(helperStartedBeforeUnsubscribe).toBe(true)
    expect(disposeWatcherProcessAndWaitMock).toHaveBeenCalledTimes(1)
    expect(watcherLifecycleState.watchedRoots.size).toBe(0)
    expect(getFileWatchCount()).toBe(0)
    await expect(
      fixture.invoke('fs:watchWorktree', 302, [{ worktreePath: repoDir }])
    ).rejects.toThrow('not registered')
  } finally {
    await fixture.close()
  }
})

it('drives crash-fuse visibility from window:visibility and keeps windowless launches resyncing', async () => {
  const fixture = await createRealPortBackend('backend-fs-vis-', true)
  try {
    const dir = join(fixture.dir, 'folder-0')
    await mkdir(dir, { recursive: true })
    stubLaunch(false)

    // Before any window exists, crash-fuse resyncs match default mode's zero-window check.
    expect(anyWindowVisible()).toBe(true)
    vi.useFakeTimers()
    let resyncs = 0
    const stopResync = startCrashFuseResync(dir, () => (resyncs += 1))
    vi.advanceTimersByTime(10_000)
    expect(resyncs).toBe(1)

    await fixture.notifyVisibility(true, true, true)
    expect(anyWindowVisible()).toBe(true)

    await fixture.notifyVisibility(true, false, false)
    expect(anyWindowVisible()).toBe(false)
    vi.advanceTimersByTime(10_000)
    resyncs = 0
    vi.advanceTimersByTime(60_000)
    expect(resyncs).toBe(0)
    expect(vi.getTimerCount()).toBe(0)

    await fixture.notifyVisibility(true, true, true)
    expect(resyncs).toBe(1)

    // A background launch with a hidden window keeps resyncing like default mode.
    stubLaunch(true)
    await fixture.notifyVisibility(true, false, false)
    expect(anyWindowVisible()).toBe(true)
    resyncs = 0
    vi.advanceTimersByTime(20_000)
    expect(resyncs).toBe(2)

    stopResync()
    vi.useRealTimers()
  } finally {
    await fixture.close()
  }
})

it('starts catalog and filesystem watcher cleanups together in registerBackendIpcRows', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'backend-ipc-rows-cleanup-'))
  testState.dir = dir
  const repoDir = join(dir, 'git-repo')
  await mkdir(join(repoDir, '.git', 'worktrees'), { recursive: true })
  await writeFile(join(repoDir, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8')
  const store = createStore()
  store.addRepo(makeRepo({ id: 'git-repo', path: repoDir }))
  const runtime = new OrcaRuntimeService(store)
  const coreIpcHost = createBackendCoreIpcHost({ sendToRenderer: () => {} })
  const lifetime = new BackendServiceLifetime()
  const services = {
    stats: new StatsCollector(),
    automations: new AutomationService(store),
    getAdditionalCodexHomePaths: () => []
  }

  registerBackendIpcRows({
    userDataPath: dir,
    coreIpcHost,
    runtime,
    store,
    services,
    hostSend: async () => {},
    callHost: async () => null,
    notifyHost: async () => {},
    registerCleanup: (cleanup) => lifetime.add(cleanup)
  })

  const catalogGate = Promise.withResolvers<void>()
  const fsGate = Promise.withResolvers<void>()
  let stopping: Promise<void> | undefined
  try {
    await syncWorktreeBaseDirectoryWatchers(store, null)
    const catalogWatch = watches.find((w) => w.dir.includes('.git'))
    expect(catalogWatch).toBeDefined()

    expect(
      await coreIpcHost.invoke(
        { channel: 'fs:watchWorktree', args: [{ worktreePath: repoDir }], senderId: 401 },
        new AbortController().signal
      )
    ).toBe('watching')

    const catalogStarted = Promise.withResolvers<void>()
    const fsStarted = Promise.withResolvers<void>()
    catalogWatch!.unsubscribe.mockImplementationOnce(() => {
      catalogStarted.resolve()
      return catalogGate.promise
    })
    disposeWatcherProcessAndWaitMock.mockImplementationOnce(() => {
      fsStarted.resolve()
      return fsGate.promise
    })

    stopping = lifetime.stop()
    // Neither gate is open yet, so cleanups that run one after the other never get here.
    await Promise.all([catalogStarted.promise, fsStarted.promise])
  } finally {
    catalogGate.resolve()
    fsGate.resolve()
    await (stopping ?? lifetime.stop())
    coreIpcHost.dispose()
    await closeTestStores()
    await rm(dir, { recursive: true, force: true })
  }
})

it('does not start lazily loaded Git or file-watch handlers when the sender closes during first load', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'backend-fs-lazy-gone-'))
  testState.dir = dir
  const repoDir = join(dir, 'repo')
  await mkdir(repoDir, { recursive: true })
  const filePath = join(repoDir, 'notes.txt')
  await writeFile(filePath, 'v1', 'utf8')
  const store = createStore()
  store.addRepo(makeRepo({ id: 'gone-repo', path: repoDir }))
  const coreIpcHost = createBackendCoreIpcHost({ sendToRenderer: () => {} })
  const disposeFs = registerBackendFilesystemIpcHandlers({
    registrar: coreIpcHost.registrar,
    store
  })
  const getStatusSpy = vi.spyOn(statusRead, 'getStatus').mockImplementation(async () => {
    throw new Error('git:status should not start')
  })
  const signal = new AbortController().signal
  try {
    const gitCall = coreIpcHost.invoke(
      {
        channel: 'git:status',
        args: [{ worktreePath: repoDir, requestToken: 't-gone' }],
        senderId: 501
      },
      signal
    )
    const watchCall = coreIpcHost.invoke(
      { channel: 'fs:watchFile', args: [{ id: 'w-gone', filePath }], senderId: 502 },
      signal
    )
    coreIpcHost.cleanupSender(501)
    coreIpcHost.cleanupSender(502)

    await Promise.all([
      expect(gitCall).rejects.toThrow('Core IPC call aborted'),
      expect(watchCall).rejects.toThrow('Core IPC call aborted')
    ])
    expect(getStatusSpy).not.toHaveBeenCalled()
    expect(watches).toHaveLength(0)
    expect(getFileWatchCount()).toBe(0)

    await expect(
      coreIpcHost.invoke(
        {
          channel: 'git:cancelAtRiskLocalFiles',
          args: [{ requestToken: 'ephemeral' }],
          senderId: 0
        },
        signal
      )
    ).resolves.toBeUndefined()
    await expect(
      coreIpcHost.invoke(
        { channel: 'fs:watchFile', args: [{ id: 'w-live', filePath }], senderId: 503 },
        signal
      )
    ).resolves.toMatchObject({ status: 'watching' })
  } finally {
    getStatusSpy.mockRestore()
    await disposeFs()
    coreIpcHost.dispose()
    await closeTestStores()
    await rm(dir, { recursive: true, force: true })
  }
})
