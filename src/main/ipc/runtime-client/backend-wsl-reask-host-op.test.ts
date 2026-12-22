import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MessageChannel, type MessagePort } from 'node:worker_threads'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as WslUncAccessGate from '../../wsl/filesystem/wsl-unc-access-gate'

type StubWindow = {
  isDestroyed: () => boolean
  isVisible: () => boolean
  isMinimized: () => boolean
  webContents: { send: (...args: unknown[]) => void }
}

const { appEmitter, sent, windows, running, stoppedDistros } = vi.hoisted(() => {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>()
  const appEmitter = {
    on(event: string, fn: (...args: unknown[]) => void) {
      let set = listeners.get(event)
      if (!set) {
        set = new Set()
        listeners.set(event, set)
      }
      set.add(fn)
    },
    off(event: string, fn: (...args: unknown[]) => void) {
      listeners.get(event)?.delete(fn)
    },
    emit(event: string, ...args: unknown[]) {
      for (const fn of Array.from(listeners.get(event) ?? [])) {
        fn(...args)
      }
    },
    listenerCount(event: string) {
      return listeners.get(event)?.size ?? 0
    },
    removeAllListeners() {
      listeners.clear()
    }
  }
  const sent: unknown[][] = []
  const windows: StubWindow[] = []
  const distros: string[] = []
  return {
    appEmitter,
    sent,
    windows,
    running: { distros, probes: 0 },
    stoppedDistros: new Set<string>()
  }
})

vi.mock('../../browser/hidden-helper-window', () => ({ isHiddenHelperContents: () => false }))
vi.mock('../../window/visibility/main-window-visibility', () => ({
  hasMainWindowBeenShown: () => true,
  isMainWindowVisible: () => true
}))
vi.mock('electron', () => ({
  app: appEmitter,
  BaseWindow: {},
  BrowserWindow: { getAllWindows: () => windows },
  ipcMain: { handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn(), removeAllListeners: vi.fn() },
  shell: { trashItem: vi.fn() },
  webContents: { fromId: () => null }
}))
vi.mock('../../ipc/filesystem/watcher-process/parcel-watcher-process', () => ({
  subscribeViaWatcherProcess: vi.fn(async () => ({ unsubscribe: vi.fn(async () => {}) })),
  disposeWatcherProcess: vi.fn(),
  disposeWatcherProcessAndWait: vi.fn(async () => {}),
  setSharedWatcherDeliveryStallListener: vi.fn()
}))
vi.mock('../../wsl/discovery/distro-catalog', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  const { resolveRunningWslDistros } = await import('../../wsl/discovery/wsl-running-distro-cache')
  type ReadOptions = Parameters<typeof resolveRunningWslDistros>[1]
  return {
    ...actual,
    listRunningWslDistrosAsync: (options: ReadOptions) =>
      resolveRunningWslDistros(() => {
        running.probes += 1
        return Promise.resolve([...running.distros])
      }, options)
  }
})
vi.mock('../../wsl/discovery/wsl-distro-registration-check', () => ({
  isWslDistroKnownUnregistered: () => Promise.resolve(false)
}))
vi.mock('../../wsl/filesystem/wsl-unc-access-gate', async (importOriginal) => {
  const actual = await importOriginal<typeof WslUncAccessGate>()
  return {
    ...actual,
    assertWslUncPathRunning: vi.fn(async (targetPath: string, wslDistro?: string) => {
      const match = /^\\\\wsl(?:\.localhost|\$)\\([^\\]+)/i.exec(targetPath)
      const distro = wslDistro ?? match?.[1]
      if (distro && stoppedDistros.has(distro.toLowerCase())) {
        throw new actual.WslDistroStoppedError(distro)
      }
      return actual.assertWslUncPathRunning(targetPath, wslDistro)
    })
  }
})

await import('../../window/app-window-routing')

import { BackendPortRpc, type BackendPort } from '../../../shared/backend/backend-port-rpc'
import {
  BACKEND_RUNTIME_CORE_IPC_HOST_METHOD,
  BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
  BackendRuntimeCoreIpcHostParamsSchema,
  BackendRuntimeCoreIpcInvokeParamsSchema,
  type BackendRuntimeCoreIpcHostParams
} from '../../../shared/backend/backend-runtime-contract'
import { createBackendCoreIpcHost } from '../../backend/backend-core-ipc-host'
import { registerBackendFilesystemIpcHandlers } from '../../backend/backend-filesystem-ipc-registration'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../persistence/persistence-test-harness'
import {
  disposeWslDeferredRunningRecheck,
  WSL_DEFERRED_RECHECK_FIRST_MS
} from '../../wsl/discovery/wsl-deferred-running-recheck'
import { hasWslDistroWorkDeferred } from '../../wsl/discovery/wsl-distro-deferred-work'
import { peekConfirmedRunningWslDistrosObservation } from '../../wsl/discovery/wsl-running-distro-cache'
import {
  broadcastWhenRegisteredWslDistroRuns,
  PREFLIGHT_WSL_DISTRO_RUNNING_CHANNEL,
  resetRendererReasksForTests,
  setWslRendererReaskDelegate
} from '../preflight/wsl-renderer-reask-deferrals'
import {
  handleDesktopHostAction,
  installBackendWslFocusRecheck
} from './backend-desktop-host-actions'

const wrapPort = (port: MessagePort): BackendPort => ({
  postMessage: (msg) => port.postMessage(msg),
  onMessage: (fn) => (port.on('message', fn), () => port.off('message', fn)),
  onClose: (fn) => (port.on('close', fn), () => port.off('close', fn)),
  close: () => port.close()
})

function startBackendPair(store: ReturnType<typeof createStore>, isQuitting: () => boolean) {
  const { port1, port2 } = new MessageChannel()
  const coreIpcHost = createBackendCoreIpcHost({ sendToRenderer: () => {} })
  let backendRpc: BackendPortRpc
  const callHost = (params: BackendRuntimeCoreIpcHostParams): Promise<unknown> =>
    backendRpc.call(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD, params, new AbortController().signal)
  const disposeFs = registerBackendFilesystemIpcHandlers({
    registrar: coreIpcHost.registrar,
    store,
    callHost
  })
  backendRpc = new BackendPortRpc(
    wrapPort(port2),
    'test-backend',
    async (method, params, signal) => {
      if (method === BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD) {
        return coreIpcHost.invoke(BackendRuntimeCoreIpcInvokeParamsSchema.parse(params), signal)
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
        return null
      }
      // Simulate Electron main's process where no backend delegate is installed.
      setWslRendererReaskDelegate(null)
      try {
        return await handleDesktopHostAction(parsed, undefined, isQuitting)
      } finally {
        setWslRendererReaskDelegate((distro, key) =>
          callHost({ op: 'wslDistroReask', distro, key }).then(() => {})
        )
      }
    },
    () => {}
  )
  return {
    invoke: (channel: string, args: unknown[]) =>
      mainRpc.call(
        BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
        { channel, args, senderId: 10 },
        new AbortController().signal
      ),
    async close() {
      await disposeFs()
      coreIpcHost.dispose()
      mainRpc.close()
      backendRpc.close()
    }
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
  // Advance past any earlier test's running-list observation so focus throttle starts fresh.
  const lastProbe = peekConfirmedRunningWslDistrosObservation()?.probeStartedAt ?? 0
  vi.advanceTimersByTime(Math.max(0, lastProbe - performance.now()) + 65_000)
  sent.length = 0
  running.distros = []
  running.probes = 0
  stoppedDistros.clear()
  windows.length = 0
  windows.push({
    isDestroyed: () => false,
    isVisible: () => true,
    isMinimized: () => false,
    webContents: { send: (...args: unknown[]) => sent.push(args) }
  })
})

afterEach(async () => {
  setWslRendererReaskDelegate(null)
  resetRendererReasksForTests()
  disposeWslDeferredRunningRecheck()
  appEmitter.removeAllListeners()
  vi.useRealTimers()
  await closeTestStores()
})

it('dedupes 10 repeated polls and two repos on one distro into one timer, one probe count matching default mode, and one broadcast', async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'backend-wsl-reask-dedup-')))
  testState.dir = dir
  const store = createStore()
  const backend = startBackendPair(store, () => false)
  try {
    stoppedDistros.add('orca-qa-dedup')
    const repoA = '\\\\wsl.localhost\\orca-qa-dedup\\home\\qa\\repo-a'
    const repoB = '\\\\wsl.localhost\\orca-qa-dedup\\home\\qa\\repo-b'

    const timersBefore = vi.getTimerCount()
    for (let i = 0; i < 10; i += 1) {
      await expect(backend.invoke('git:status', [{ worktreePath: repoA }])).rejects.toThrow(
        'is not running'
      )
    }
    await expect(backend.invoke('git:status', [{ worktreePath: repoB }])).rejects.toThrow(
      'is not running'
    )
    await expect(
      backend.invoke('git:branchCompare', [{ worktreePath: repoB, baseRef: 'main' }])
    ).rejects.toThrow('is not running')
    await vi.waitFor(() => expect(hasWslDistroWorkDeferred(['renderer-reask:'])).toBe(true))

    // Exactly one deferred-recheck timer armed for the distro across 10 polls + 2 repos + branchCompare.
    expect(vi.getTimerCount() - timersBefore).toBe(1)

    running.distros = ['orca-qa-dedup']
    await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_FIRST_MS)
    await Promise.resolve()
    const backendModeProbes = running.probes
    expect(backendModeProbes).toBe(1)
    expect(sent).toEqual([[PREFLIGHT_WSL_DISTRO_RUNNING_CHANNEL, 'orca-qa-dedup']])
    expect(vi.getTimerCount()).toBe(0)

    // Compare against default mode: same 1 timer, 1 `wsl --list --running` probe, 1 broadcast.
    sent.length = 0
    running.distros = []
    running.probes = 0
    setWslRendererReaskDelegate(null)
    for (let i = 0; i < 10; i += 1) {
      await broadcastWhenRegisteredWslDistroRuns('orca-qa-default', 'git-status')
    }
    await broadcastWhenRegisteredWslDistroRuns('orca-qa-default', 'git-branch-compare')
    expect(vi.getTimerCount()).toBe(1)
    running.distros = ['orca-qa-default']
    await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_FIRST_MS)
    await Promise.resolve()
    expect(running.probes).toBe(backendModeProbes)
    expect(sent).toEqual([[PREFLIGHT_WSL_DISTRO_RUNNING_CHANNEL, 'orca-qa-default']])
  } finally {
    await backend.close()
    await rm(dir, { recursive: true, force: true })
  }
})

it('survives a backend restart in Electron main so a refused Git panel recovers against the restarted backend', async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'backend-wsl-restart-')))
  testState.dir = dir
  const repoPath = join(dir, 'local-repo')
  await mkdir(repoPath, { recursive: true })
  execFileSync('git', ['init', '-q', '-b', 'main', repoPath])
  execFileSync(
    'git',
    [
      '-c',
      'user.email=test@orca.local',
      '-c',
      'user.name=Orca Test',
      'commit',
      '--allow-empty',
      '-qm',
      'init'
    ],
    {
      cwd: repoPath
    }
  )
  const store = createStore()
  store.addRepo(makeRepo({ id: 'repo-1', path: repoPath }))

  let backend1: ReturnType<typeof startBackendPair> | undefined
  let backend2: ReturnType<typeof startBackendPair> | undefined
  try {
    backend1 = startBackendPair(store, () => false)
    const timersBefore = vi.getTimerCount()
    stoppedDistros.add('orca-qa-restart')
    await expect(
      backend1.invoke('git:status', [
        { worktreePath: '\\\\wsl.localhost\\orca-qa-restart\\home\\qa\\repo' }
      ])
    ).rejects.toThrow('is not running')
    await vi.waitFor(() => expect(hasWslDistroWorkDeferred(['renderer-reask:'])).toBe(true))
    expect(vi.getTimerCount() - timersBefore).toBe(1)

    // Backend #1 crashes / restarts; main's wait stays armed.
    await backend1.close()
    backend1 = undefined
    expect(hasWslDistroWorkDeferred(['renderer-reask:'])).toBe(true)
    expect(vi.getTimerCount() - timersBefore).toBe(1)

    backend2 = startBackendPair(store, () => false)

    // Distro starts running: main emits preflight:wslDistroRunning, and the panel re-reads backend #2.
    stoppedDistros.clear()
    running.distros = ['orca-qa-restart']
    await vi.advanceTimersByTimeAsync(WSL_DEFERRED_RECHECK_FIRST_MS)
    await Promise.resolve()
    expect(sent).toEqual([[PREFLIGHT_WSL_DISTRO_RUNNING_CHANNEL, 'orca-qa-restart']])

    const recovered = await backend2.invoke('git:status', [{ worktreePath: repoPath }])
    expect(recovered).toMatchObject({ entries: [] })
  } finally {
    await backend1?.close()
    await backend2?.close()
    await rm(dir, { recursive: true, force: true })
  }
})

it('runs no wait or timer when nothing was refused, rechecks on any window focus, and ignores reasks while quitting', async () => {
  let quitting = false
  const disposeFocus = installBackendWslFocusRecheck(() => quitting)
  try {
    // Nothing refused: 5 focus events arm nothing and run zero probes.
    for (let i = 0; i < 5; i += 1) {
      appEmitter.emit('browser-window-focus')
    }
    await Promise.resolve()
    expect(running.probes).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    expect(hasWslDistroWorkDeferred(['renderer-reask:'])).toBe(false)

    // Main quitting: wslDistroReask arms nothing.
    quitting = true
    await handleDesktopHostAction(
      { op: 'wslDistroReask', distro: 'orca-qa-quit', key: 'git-status' },
      undefined,
      () => quitting
    )
    expect(hasWslDistroWorkDeferred(['renderer-reask:'])).toBe(false)
    expect(vi.getTimerCount()).toBe(0)

    // Active refusal: focus rechecks once (matching default mode) and broadcasts when running.
    quitting = false
    await handleDesktopHostAction(
      { op: 'wslDistroReask', distro: 'orca-qa-focus', key: 'git-status' },
      undefined,
      () => quitting
    )
    expect(hasWslDistroWorkDeferred(['renderer-reask:'])).toBe(true)
    running.distros = ['orca-qa-focus']
    appEmitter.emit('browser-window-focus')
    await vi.waitFor(() => {
      expect(sent).toEqual([[PREFLIGHT_WSL_DISTRO_RUNNING_CHANNEL, 'orca-qa-focus']])
    })
    expect(running.probes).toBe(1)
  } finally {
    disposeFocus()
  }
  expect(appEmitter.listenerCount('browser-window-focus')).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})
