import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BackendPortRpc } from '../../../shared/backend/backend-port-rpc'
import { connectBackendFilesystemPorts } from '../../backend/backend-filesystem-port-test-harness'
import type { Store } from '../../persistence/loading-store/store'

const state = vi.hoisted(() => {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>()
  const sent: unknown[][] = []
  const distros: string[] = ['Other']
  return {
    appEmitter: {
      on: (ev: string, fn: (...args: unknown[]) => void) =>
        (listeners.get(ev) ?? listeners.set(ev, new Set()).get(ev)!).add(fn),
      off: (ev: string, fn: (...args: unknown[]) => void) => listeners.get(ev)?.delete(fn),
      emit: (ev: string, ...args: unknown[]) => listeners.get(ev)?.forEach((fn) => fn(...args)),
      listenerCount: (ev: string) => listeners.get(ev)?.size ?? 0,
      removeAllListeners: () => listeners.clear()
    },
    sent,
    running: { distros, probes: 0 },
    onSend: (_args: unknown[]): void => {},
    checkUnregistered: async (_distro: string): Promise<boolean> => false
  }
})

const stubWin = {
  isDestroyed: () => false,
  isVisible: () => true,
  isMinimized: () => false,
  webContents: { send: (...args: unknown[]) => (state.sent.push(args), state.onSend(args)) }
}

vi.mock('../../browser/hidden-helper-window', () => ({ isHiddenHelperContents: () => false }))
vi.mock('../../window/visibility/main-window-visibility', () => ({
  hasMainWindowBeenShown: () => true,
  isMainWindowVisible: () => true
}))
vi.mock('electron', () => ({
  app: state.appEmitter,
  BaseWindow: {},
  BrowserWindow: { getAllWindows: () => [stubWin] },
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
vi.mock('../../wsl/execution/wsl-exe-process', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  runWslExe: async (args: string[]) =>
    args.includes('--running')
      ? ((state.running.probes += 1), state.running.distros.join('\n'))
      : 'Ubuntu\nOther\nOtherStop'
}))
vi.mock('../../wsl/discovery/wsl-installation', () => ({
  peekWslInstallation: () => 'present',
  peekWslInstallationAndRefreshIfDue: () => 'present',
  readWslInstallation: async () => 'present'
}))
vi.mock('../../wsl/discovery/wsl-distro-registration-check', () => ({
  isWslDistroKnownUnregistered: (distro: string) => state.checkUnregistered(distro)
}))
vi.mock('../worktrees/removal/registered-worktree-roots-cache', () => ({
  resolveRegisteredWorktreePath: async (p: string) => p
}))
vi.mock('../../git/source-control/status/status-read', () => ({
  getStatus: async () => ({ entries: [] })
}))
vi.mock('../../git/source-control/comparisons/branch-compare', () => ({
  getBranchCompare: async () => ({ files: [], ahead: 0, behind: 0 })
}))

const WSL_REPO = '\\\\wsl.localhost\\Ubuntu\\home\\qa\\repo'
const WSL_REPO_B = '\\\\wsl.localhost\\Ubuntu\\home\\qa\\repo-b'
const WSL_RESTART_REPO = '\\\\wsl.localhost\\OtherStop\\home\\qa\\repo'
const realPlatform = process.platform
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Stub store satisfies git:status and branchCompare when path resolution and git reads are stubbed.
const minimalStore = {
  getRepos: () => [],
  getWorktrees: () => [],
  getSettings: () => ({})
} as unknown as Store

/** Drains MessagePort turns and microtasks without advancing fake timers. */
async function flushPorts(turns = 5): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await new Promise<void>((r) => setImmediate(r))
  }
}

async function advanceAndFlush(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
  await flushPorts()
}

async function loadMainProcess() {
  vi.resetModules()
  await import('../../window/app-window-routing')
  return {
    actions: await import('./backend-desktop-host-actions'),
    reask: await import('../preflight/wsl-renderer-reask-deferrals'),
    deferred: await import('../../wsl/discovery/wsl-distro-deferred-work'),
    recheck: await import('../../wsl/discovery/wsl-deferred-running-recheck')
  }
}

type MainProcess = Awaited<ReturnType<typeof loadMainProcess>>

/** Boots an isolated backend module copy and warms lazy Git groups inside its own module graph. */
async function startBackendProcess(getMain: () => MainProcess, warmBranchCompare = false) {
  vi.resetModules()
  const { createBackendCoreIpcHost } = await import('../../backend/backend-core-ipc-host')
  const { registerBackendFilesystemIpcHandlers } =
    await import('../../backend/backend-filesystem-ipc-registration')
  const deferred = await import('../../wsl/discovery/wsl-distro-deferred-work')
  const pair = connectBackendFilesystemPorts({
    createHost: createBackendCoreIpcHost,
    registerHandlers: registerBackendFilesystemIpcHandlers,
    store: minimalStore,
    onHostAction: async (parsed) =>
      parsed.op === 'send'
        ? null
        : getMain().actions.handleDesktopHostAction(parsed, undefined, () => false)
  })
  const invoke = (ch: string, args: unknown[]) => pair.invoke(ch, 10, args)
  await invoke('git:status', [{ worktreePath: '/warm' }])
  if (warmBranchCompare) {
    await invoke('git:branchCompare', [{ worktreePath: '/warm', baseRef: 'main' }])
  }
  return { ...pair, deferred, invoke }
}

async function startTwoProcesses(warmBranchCompare = false) {
  let main!: MainProcess
  const backend = await startBackendProcess(() => main, warmBranchCompare)
  // Load main last so main's lazy focus-recheck import resolves in main's own module graph.
  main = await loadMainProcess()
  expect(backend.deferred).not.toBe(main.deferred)
  let activeRpc: BackendPortRpc | null = backend.mainRpc
  const disposeFocus = main.actions.installBackendWslFocusRecheck(() => false, {
    callRuntimeControl: (method, params) =>
      activeRpc
        ? activeRpc.call(method, params, new AbortController().signal)
        : Promise.reject(new Error('Orca disconnected.'))
  })
  return {
    main,
    backend,
    setActiveRpc: (rpc: BackendPortRpc | null) => void (activeRpc = rpc),
    disposeMain: () => (disposeFocus(), main.reask.resetRendererReasksForTests())
  }
}

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
  vi.advanceTimersByTime(200_000)
  state.sent.length = state.running.probes = 0
  state.running.distros = ['Other']
  state.onSend = () => {}
  state.checkUnregistered = async () => false
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true })
  state.appEmitter.removeAllListeners()
  vi.useRealTimers()
})

const expectRefused = (
  backend: { invoke: (ch: string, args: unknown[]) => Promise<unknown> },
  worktreePath: string,
  channel = 'git:status',
  extra: Record<string, unknown> = {}
) => expect(backend.invoke(channel, [{ worktreePath, ...extra }])).rejects.toThrow('is not running')

const expectOk = (
  backend: { invoke: (ch: string, args: unknown[]) => Promise<unknown> },
  args: Record<string, unknown>
) => expect(backend.invoke('git:status', [args])).resolves.toEqual({ entries: [] })

it('recovers at 22s on outside start + focus with no echo, and survives backend restarts with real gate', async () => {
  const { main, backend: backend1, setActiveRpc, disposeMain } = await startTwoProcesses()
  let backend2: Awaited<ReturnType<typeof startBackendProcess>> | undefined
  let backend3: Awaited<ReturnType<typeof startBackendProcess>> | undefined
  try {
    const t0 = Date.now()
    await expectRefused(backend1, WSL_REPO)
    await flushPorts()
    expect(main.deferred.hasWslDistroWorkDeferred(['renderer-reask:'])).toBe(true)

    let recoveredAtMs: number | null = null
    state.onSend = () => {
      void backend1.invoke('git:status', [{ worktreePath: WSL_REPO }]).then(
        () => (recoveredAtMs ??= Date.now() - t0),
        () => {}
      )
    }

    await vi.advanceTimersByTimeAsync(20_000)
    state.running.distros = ['Other', 'Ubuntu']
    await vi.advanceTimersByTimeAsync(2_000)
    state.appEmitter.emit('browser-window-focus')
    await vi.dynamicImportSettled()
    await flushPorts()

    expect(recoveredAtMs).toBe(22_000)
    expect(backend1.mainNotifies).toEqual([{ channel: 'wsl:distroRunning', args: ['Ubuntu'] }])
    expect(backend1.hostActions.filter((op) => op.op === 'wslDistroWoken')).toHaveLength(0)

    // Backend restart mid-wait: backend2 holds its own 60s hold and recovers when main relays running.
    state.onSend = () => {}
    state.sent.length = 0
    await expectRefused(backend1, WSL_RESTART_REPO)
    await flushPorts()
    await backend1.close()
    setActiveRpc(null)
    expect(main.deferred.hasWslDistroWorkDeferred(['renderer-reask:'])).toBe(true)

    backend2 = await startBackendProcess(() => main)
    expect(backend2.deferred).not.toBe(main.deferred)
    setActiveRpc(backend2.mainRpc)
    await expectRefused(backend2, WSL_RESTART_REPO)
    await flushPorts()
    state.running.distros = ['Other', 'Ubuntu', 'OtherStop']
    await advanceAndFlush(main.recheck.WSL_DEFERRED_RECHECK_FIRST_MS)
    expect(state.sent).toEqual([['preflight:wslDistroRunning', 'OtherStop']])
    expect(backend2.mainNotifies).toEqual([{ channel: 'wsl:distroRunning', args: ['OtherStop'] }])
    await expectOk(backend2, { worktreePath: WSL_RESTART_REPO })

    // Lost main->backend note while disconnected never sticks: fresh backend3 recovers immediately.
    state.sent.length = 0
    state.running.distros = ['Other', 'Ubuntu']
    await vi.advanceTimersByTimeAsync(65_000)
    await expectRefused(backend2, WSL_RESTART_REPO)
    await flushPorts()
    await backend2.close()
    backend2 = undefined
    setActiveRpc(null)
    state.running.distros = ['Other', 'Ubuntu', 'OtherStop']
    await advanceAndFlush(main.recheck.WSL_DEFERRED_RECHECK_FIRST_MS)
    expect(state.sent).toEqual([['preflight:wslDistroRunning', 'OtherStop']])
    backend3 = await startBackendProcess(() => main)
    setActiveRpc(backend3.mainRpc)
    await expectOk(backend3, { worktreePath: WSL_RESTART_REPO })
  } finally {
    disposeMain()
    await Promise.all([backend1.close(), backend2?.close(), backend3?.close()])
  }
})

it('signals main at once when a Git user act wakes a refused distro after the first poll, with no echo or repeat notes', async () => {
  const { backend, disposeMain } = await startTwoProcesses()
  try {
    await expectRefused(backend, WSL_REPO)
    await flushPorts()
    await vi.advanceTimersByTimeAsync(31_000)
    expect(state.sent).toEqual([])
    const wakeAt = Date.now()
    let signalDelayMs: number | null = null
    state.onSend = () => {
      signalDelayMs ??= Date.now() - wakeAt
    }
    state.running.distros = ['Other', 'Ubuntu']
    await expectOk(backend, { worktreePath: WSL_REPO, wakeWslDistro: true })
    await flushPorts()
    expect(signalDelayMs).toBe(0)
    expect(state.sent).toEqual([['preflight:wslDistroRunning', 'Ubuntu']])
    expect(backend.hostActions.filter((op) => op.op === 'wslDistroWoken')).toEqual([
      { op: 'wslDistroWoken', distro: 'Ubuntu' }
    ])
    expect(backend.mainNotifies).toEqual([])
    await expectOk(backend, { worktreePath: WSL_REPO, wakeWslDistro: true })
    await flushPorts()
    expect(backend.hostActions.filter((op) => op.op === 'wslDistroWoken')).toHaveLength(1)
  } finally {
    disposeMain()
    await backend.close()
  }
})

it('dedupes 10 polls + 2 repos + branchCompare into one timer/probe/notify/broadcast and normal mode sends nothing', async () => {
  const { main, backend, disposeMain } = await startTwoProcesses(true)
  try {
    const timersBefore = vi.getTimerCount()
    for (let i = 0; i < 10; i += 1) {
      await expectRefused(backend, WSL_REPO)
    }
    await expectRefused(backend, WSL_REPO_B)
    await expectRefused(backend, WSL_REPO_B, 'git:branchCompare', { baseRef: 'main' })
    await flushPorts()
    expect(vi.getTimerCount() - timersBefore).toBe(1)
    state.running.probes = 0
    state.running.distros = ['Other', 'Ubuntu']
    await advanceAndFlush(main.recheck.WSL_DEFERRED_RECHECK_FIRST_MS)
    expect(state.running.probes).toBe(1)
    expect(state.sent).toEqual([['preflight:wslDistroRunning', 'Ubuntu']])
    expect(backend.mainNotifies).toEqual([{ channel: 'wsl:distroRunning', args: ['Ubuntu'] }])
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    disposeMain()
    await backend.close()
  }
  const normal = await loadMainProcess()
  state.sent.length = state.running.probes = 0
  state.running.distros = ['Other']
  try {
    for (let i = 0; i < 10; i += 1) {
      await normal.reask.broadcastWhenRegisteredWslDistroRuns('Ubuntu', 'git-status')
    }
    await normal.reask.broadcastWhenRegisteredWslDistroRuns('Ubuntu', 'git-branch-compare')
    expect(vi.getTimerCount()).toBe(1)
    state.running.distros = ['Other', 'Ubuntu']
    await advanceAndFlush(normal.recheck.WSL_DEFERRED_RECHECK_FIRST_MS)
    expect(state.running.probes).toBe(1)
    expect(state.sent).toEqual([['preflight:wslDistroRunning', 'Ubuntu']])
  } finally {
    normal.reask.resetRendererReasksForTests()
    normal.recheck.disposeWslDeferredRunningRecheck()
  }
})

it('ignores focus when nothing refused, ignores reasks while quitting, and keeps timer alive on vetoed quit', async () => {
  const main = await loadMainProcess()
  let quitting = false
  const disposeFocus = main.actions.installBackendWslFocusRecheck(() => quitting)
  const sendReask = () =>
    main.actions.handleDesktopHostAction(
      { op: 'wslDistroReask', distro: 'Ubuntu', key: 'git-status' },
      undefined,
      () => quitting
    )
  try {
    for (let i = 0; i < 5; i += 1) {
      state.appEmitter.emit('browser-window-focus')
    }
    await flushPorts()
    expect(state.running.probes).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    quitting = true
    await sendReask()
    expect(main.deferred.hasWslDistroWorkDeferred(['renderer-reask:'])).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
    // Vetoed quit during registry read: timer stays alive because will-quit never ran.
    quitting = false
    const regDeferred = Promise.withResolvers<boolean>()
    state.checkUnregistered = () => regDeferred.promise
    const inFlight = sendReask()
    quitting = true
    regDeferred.resolve(false)
    await inFlight
    quitting = false
    state.checkUnregistered = async () => false
    expect(main.deferred.hasWslDistroWorkDeferred(['renderer-reask:'])).toBe(true)
    expect(vi.getTimerCount()).toBe(1)
    state.running.distros = ['Other', 'Ubuntu']
    await advanceAndFlush(main.recheck.WSL_DEFERRED_RECHECK_FIRST_MS)
    expect(state.sent).toEqual([['preflight:wslDistroRunning', 'Ubuntu']])
  } finally {
    disposeFocus()
    main.reask.resetRendererReasksForTests()
  }
  expect(state.appEmitter.listenerCount('browser-window-focus')).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})
