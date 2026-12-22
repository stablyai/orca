import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BackendPortRpc } from '../../shared/backend/backend-port-rpc'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { connectBackendFilesystemPorts } from './backend-filesystem-port-test-harness'
import type { BackendExposedCoreServices } from './core-runtime'

const state = vi.hoisted(() => {
  const map = new Map<string, Set<(...a: unknown[]) => void>>()
  const sent: unknown[][] = []
  const distros: string[] = ['Other']
  return {
    app: {
      on: (ev: string, fn: (...a: unknown[]) => void) =>
        (map.get(ev) ?? map.set(ev, new Set()).get(ev)!).add(fn),
      off: (ev: string, fn: (...a: unknown[]) => void) => map.get(ev)?.delete(fn),
      emit: (ev: string, ...a: unknown[]) => map.get(ev)?.forEach((fn) => fn(...a)),
      listenerCount: (ev: string) => map.get(ev)?.size ?? 0,
      removeAllListeners: () => map.clear()
    },
    sent,
    running: { distros, probes: 0 },
    visible: true,
    onSend: (_a: unknown[]): void => {}
  }
})

const noop = () => {}
const unsub = () => noop
const stubWin = {
  isDestroyed: () => false,
  isVisible: () => state.visible,
  isMinimized: () => false,
  webContents: {
    isDestroyed: () => false,
    send: (...a: unknown[]) => (state.sent.push(a), state.onSend(a))
  }
}

vi.mock('../browser/hidden-helper-window', () => ({ isHiddenHelperContents: () => false }))
vi.mock('../window/visibility/main-window-visibility', () => ({
  hasMainWindowBeenShown: () => true,
  isMainWindowVisible: () => state.visible,
  onMainWindowBecameVisible: unsub,
  onMainWindowHidden: unsub
}))
vi.mock('electron', () => ({
  app: state.app,
  BrowserWindow: { getAllWindows: () => [stubWin] },
  shell: {},
  webContents: { fromId: () => null }
}))
vi.mock('../ipc/filesystem/watcher-process/parcel-watcher-process', () => ({
  disposeWatcherProcessAndWait: async () => {}
}))
vi.mock('../wsl/execution/wsl-exe-process', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  runWslExe: async (args: string[]) =>
    args.includes('--running')
      ? ((state.running.probes += 1), state.running.distros.join('\n'))
      : 'Ubuntu\nOther\nOtherStop'
}))
vi.mock('../wsl/discovery/wsl-installation', () => ({
  peekWslInstallation: () => 'present',
  peekWslInstallationAndRefreshIfDue: () => 'present',
  readWslInstallation: async () => 'present'
}))
vi.mock('../wsl/discovery/wsl-distro-registration-check', () => ({
  isWslDistroKnownUnregistered: async () => false
}))
vi.mock('../ipc/worktrees/removal/registered-worktree-roots-cache', () => ({
  resolveRegisteredWorktreePath: async (p: string) => p
}))
vi.mock('../git/source-control/status/status-read', () => ({
  getStatus: async () => ({ entries: [] })
}))
vi.mock('../git/source-control/comparisons/branch-compare', () => ({
  getBranchCompare: async () => ({ files: [], ahead: 0, behind: 0 })
}))

const WSL_A = '\\\\wsl.localhost\\Ubuntu\\home\\qa\\repo'
const WSL_B = '\\\\wsl.localhost\\Ubuntu\\home\\qa\\repo-b'
const WSL_R = '\\\\wsl.localhost\\OtherStop\\home\\qa\\repo'
const realPlatform = process.platform
const repos = [WSL_A, WSL_B, WSL_R].map((path, i) => ({
  id: ['repo-a', 'repo-b', 'repo-r'][i]!,
  path,
  displayName: `R${i}`,
  badgeColor: '',
  addedAt: i + 1
}))
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Stub store covers repo lookup, in-use pruning, and settings for WSL refusal tests.
const stubStore = {
  getRepos: () => repos,
  getRepo: (id: string) => repos.find((r) => r.id === id),
  getProjects: () => [],
  getWorktrees: () => [],
  getAllWorktreeMeta: () => ({}),
  getFolderWorkspaces: () => [],
  getSettings: () => ({}),
  getProfileStorageDirectory: () => '/tmp/orca-wsl-reask',
  onSettingsChanged: unsub,
  onStateWritten: unsub
} as unknown as Store

async function flush(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await new Promise<void>((r) => setImmediate(r))
  }
}
const step = async (ms: number) => (await vi.advanceTimersByTimeAsync(ms), flush())

async function loadMain() {
  vi.resetModules()
  await import('../window/app-window-routing')
  return {
    actions: await import('../ipc/runtime-client/backend-desktop-host-actions'),
    deferred: await import('../wsl/discovery/wsl-distro-deferred-work'),
    launch: await import('../wsl/discovery/wsl-distro-launch-signal')
  }
}
type MainCopy = Awaited<ReturnType<typeof loadMain>>

async function startBackend(getMain: () => MainCopy, withAll = false) {
  vi.resetModules()
  const [hostM, fsM, wslM, coreM, catM, reask, deferred, recheck] = await Promise.all([
    import('./backend-core-ipc-host'),
    import('./backend-filesystem-ipc-registration'),
    import('./backend-wsl-reask'),
    import('./backend-core-ipc-registration'),
    import('./backend-catalog-ipc-registration'),
    import('../ipc/preflight/wsl-renderer-reask-deferrals'),
    import('../wsl/discovery/wsl-distro-deferred-work'),
    import('../wsl/discovery/wsl-deferred-running-recheck')
  ])
  const pair = connectBackendFilesystemPorts({
    createHost: hostM.createBackendCoreIpcHost,
    registerHandlers: fsM.registerBackendFilesystemIpcHandlers,
    store: stubStore,
    setup: ({ registrar, hostSend, callHost }) => {
      const disposeWsl = wslM.installBackendWslReask({ registrar, hostSend, callHost })
      let disposeCat: (() => Promise<void>) | undefined
      if (withAll) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Refusal paths only touch store and reask registration.
        const runtime = { setCatalogDesktopSink: noop } as unknown as OrcaRuntimeService
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only hooks:readIssueCommand is invoked here.
        const services = {
          getAdditionalCodexHomePaths: () => []
        } as unknown as BackendExposedCoreServices
        const base = {
          registrar,
          userDataPath: '/tmp/orca-wsl-reask',
          runtime,
          store: stubStore,
          hostSend
        }
        coreM.registerBackendCoreIpcHandlers({
          ...base,
          services,
          hasLiveDesktopRenderer: () => true,
          hostTrash: async () => {}
        })
        disposeCat = catM.registerBackendCatalogIpcHandlers(base)
      }
      return async () => {
        disposeWsl()
        await disposeCat?.()
        reask.resetRendererReasksForTests()
      }
    },
    onHostAction: async (parsed) =>
      parsed.op !== 'send'
        ? getMain().actions.handleDesktopHostAction(parsed)
        : (getMain().actions.routeBackendHostSend(parsed, {
            broadcastToWindows: (ch, args) => stubWin.webContents.send(ch, ...args),
            noteAiVaultScanProgress: noop,
            translatePRRefreshEvent: (ev) => ev
          }),
          null)
  })
  const invoke = (ch: string, args: unknown[]) => pair.invoke(ch, 10, args)
  await invoke('git:status', [{ worktreePath: '/warm' }])
  if (withAll) {
    await invoke('git:branchCompare', [{ worktreePath: '/warm', baseRef: 'main' }])
  }
  return { ...pair, deferred, recheck, invoke }
}

async function startTwo(withAll = false) {
  // Load main first so backend's lazy IPC imports stay inside backend's own module graph.
  const main = await loadMain()
  const backend = await startBackend(() => main, withAll)
  expect(backend.deferred).not.toBe(main.deferred)
  let rpc: BackendPortRpc | null = backend.mainRpc
  const disposeMain = main.actions.forwardWslSignalsToBackend(
    {
      callRuntimeControl: (m, p) =>
        rpc ? rpc.call(m, p, new AbortController().signal) : Promise.reject(new Error('offline'))
    },
    () => false
  )
  return { main, backend, setRpc: (r: BackendPortRpc | null) => void (rpc = r), disposeMain }
}

async function startNormal() {
  vi.resetModules()
  await import('../window/app-window-routing')
  const [hostM, fsM, reask, recheck, focusM] = await Promise.all([
    import('./backend-core-ipc-host'),
    import('./backend-filesystem-ipc-registration'),
    import('../ipc/preflight/wsl-renderer-reask-deferrals'),
    import('../wsl/discovery/wsl-deferred-running-recheck'),
    import('../wsl/host-lifecycle/wsl-stopped-distro-recheck')
  ])
  const host = hostM.createBackendCoreIpcHost()
  const disposeFs = fsM.registerBackendFilesystemIpcHandlers({
    registrar: host.registrar,
    store: stubStore
  })
  const focus = focusM.createWslFocusRecheck(focusM.recheckStoppedWslDistros, {
    pruneReadWaits: reask.pruneUnwantedReasks
  })
  const onFocus = (): void => void focus().catch(noop)
  state.app.on('browser-window-focus', onFocus)
  const invoke = (ch: string, args: unknown[]) =>
    host.invoke(
      { channel: ch === 'git:branchCompare' ? ch : 'git:status', args, senderId: 1 },
      new AbortController().signal
    )
  await invoke('git:status', [{ worktreePath: '/warm' }])
  return {
    invoke,
    dispose: async () => (
      state.app.off('browser-window-focus', onFocus),
      await disposeFs(),
      host.dispose(),
      reask.resetRendererReasksForTests(),
      recheck.disposeWslDeferredRunningRecheck()
    )
  }
}

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
  vi.advanceTimersByTime(200_000)
  state.sent.length = state.running.probes = 0
  state.running.distros = ['Other']
  state.visible = true
  state.onSend = noop
})
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true })
  state.app.removeAllListeners()
  vi.useRealTimers()
})

type Invoker = { invoke: (ch: string, args: unknown[]) => Promise<unknown> }
const expectRefused = (t: Invoker, worktreePath: string, ch = 'git:status', extra = {}) =>
  expect(t.invoke(ch, [{ worktreePath, ...extra }])).rejects.toThrow('is not running')
const expectOk = (t: Invoker, args: Record<string, unknown>) =>
  expect(t.invoke('git:status', [args])).resolves.toEqual({ entries: [] })
const hasWait = (d: { hasWslDistroWorkDeferred: (p: readonly string[]) => boolean }) =>
  d.hasWslDistroWorkDeferred(['renderer-reask:'])

async function runRecoveryScript(target: Invoker, onBeforeFocus?: () => void) {
  state.sent.length = state.running.probes = 0
  state.running.distros = ['Other']
  const t0 = Date.now()
  await expectRefused(target, WSL_A)
  await flush()
  let outsideMs: number | null = null
  const done = Promise.withResolvers<void>()
  state.onSend = () =>
    void target.invoke('git:status', [{ worktreePath: WSL_A }]).then(() => {
      outsideMs ??= Date.now() - t0
      done.resolve()
    }, noop)
  await step(20_000)
  state.running.distros = ['Other', 'Ubuntu']
  await step(2_000)
  onBeforeFocus?.()
  state.app.emit('browser-window-focus')
  await flush()
  expect(outsideMs).toBeNull()
  await step(8_000)
  await done.promise

  state.onSend = noop
  state.sent.length = 0
  state.running.distros = ['Other']
  await step(65_000)
  await expectRefused(target, WSL_R)
  await flush()
  await step(30_000)
  expect(state.sent).toEqual([])
  await step(1_000)
  const wakeAt = Date.now()
  let userActMs: number | null = null
  state.onSend = () => (userActMs ??= Date.now() - wakeAt)
  state.running.distros = ['Other', 'OtherStop']
  await expectOk(target, { worktreePath: WSL_R, wakeWslDistro: true })
  await flush()
  return { outsideMs, userActMs }
}

it('recovers at the same times as normal mode on outside start (30 s) and Git user act after first check (at once)', async () => {
  const { backend, disposeMain } = await startTwo()
  let backendTimes: Awaited<ReturnType<typeof runRecoveryScript>>
  let focusNotifies = 0
  let checkOps = 0
  try {
    backendTimes = await runRecoveryScript(
      backend,
      () => (backend.mainNotifies.length = backend.hostActions.length = 0)
    )
    focusNotifies = backend.mainNotifies.filter((n) => n.channel === 'wsl:windowFocused').length
    checkOps = backend.hostActions.filter((op) => op.op === 'shownVisibleWindow').length
  } finally {
    disposeMain()
    await backend.close()
  }
  const normal = await startNormal()
  try {
    expect(backendTimes).toEqual({ outsideMs: 30_000, userActMs: 0 })
    expect(await runRecoveryScript(normal)).toEqual(backendTimes)
    expect(focusNotifies).toBe(1)
    expect(checkOps).toBeGreaterThanOrEqual(1)
  } finally {
    await normal.dispose()
  }
})

it('dedupes 10 polls, 2 repos, compare, hooks and base ref into one timer, one list per check and one message while main holds no wait', async () => {
  const { main, backend, disposeMain } = await startTwo(true)
  try {
    const timersBefore = vi.getTimerCount()
    for (let i = 0; i < 10; i += 1) {
      await expectRefused(backend, WSL_A)
    }
    await expectRefused(backend, WSL_B)
    await expectRefused(backend, WSL_B, 'git:branchCompare', { baseRef: 'main' })
    const hookRes = await backend.invoke('hooks:readIssueCommand', [{ repoId: 'repo-a' }])
    const refRes = await backend.invoke('repos:getBaseRefDefault', [{ repoId: 'repo-b' }])
    expect([hookRes, refRes]).toEqual([
      expect.objectContaining({ refusedWslDistro: 'Ubuntu' }),
      expect.objectContaining({ refusedWslDistro: 'Ubuntu' })
    ])
    await flush()
    expect([
      vi.getTimerCount() - timersBefore,
      hasWait(main.deferred),
      hasWait(backend.deferred)
    ]).toEqual([1, false, true])
    expect(backend.hostActions).toEqual([])
    state.running.probes = 0
    state.running.distros = ['Other', 'Ubuntu']
    await step(backend.recheck.WSL_DEFERRED_RECHECK_FIRST_MS)
    expect(state.running.probes).toBe(1)
    expect(backend.hostActions).toEqual([
      { op: 'shownVisibleWindow' },
      { op: 'send', senderId: null, channel: 'preflight:wslDistroRunning', args: ['Ubuntu'] }
    ])
    expect(state.sent).toEqual([['preflight:wslDistroRunning', 'Ubuntu']])
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    disposeMain()
    await backend.close()
  }
})

it('re-arms on a restarted backend after a mid-wait kill and sends one message once running', async () => {
  const { main, backend: backend1, setRpc, disposeMain } = await startTwo()
  let backend2: Awaited<ReturnType<typeof startBackend>> | undefined
  try {
    await expectRefused(backend1, WSL_R)
    await flush()
    expect([hasWait(backend1.deferred), hasWait(main.deferred)]).toEqual([true, false])
    await backend1.close()
    setRpc(null)
    backend2 = await startBackend(() => main)
    expect(backend2.deferred).not.toBe(backend1.deferred)
    expect(backend2.deferred).not.toBe(main.deferred)
    setRpc(backend2.mainRpc)
    await expectRefused(backend2, WSL_R)
    await flush()
    expect(hasWait(backend2.deferred)).toBe(true)
    expect(state.sent).toEqual([])
    state.running.distros = ['Other', 'OtherStop']
    await step(backend2.recheck.WSL_DEFERRED_RECHECK_FIRST_MS)
    expect(state.sent).toEqual([['preflight:wslDistroRunning', 'OtherStop']])
    await expectOk(backend2, { worktreePath: WSL_R })
  } finally {
    disposeMain()
    await Promise.all([backend1.close(), backend2?.close()])
  }
})

it('skips listing when no shown window exists, ends the stopped hold on main launch signal, and stays silent off Windows', async () => {
  const { main, backend, disposeMain } = await startTwo()
  try {
    state.visible = false
    await expectRefused(backend, WSL_A)
    await flush()
    state.running.probes = backend.hostActions.length = 0
    await step(backend.recheck.WSL_DEFERRED_RECHECK_FIRST_MS)
    await step(backend.recheck.WSL_DEFERRED_RECHECK_FIRST_MS * 2)
    expect([state.running.probes, state.sent]).toEqual([0, []])
    expect(backend.hostActions).toEqual([
      { op: 'shownVisibleWindow' },
      { op: 'shownVisibleWindow' }
    ])
    state.visible = true
    state.running.distros = ['Other', 'Ubuntu']
    await step(backend.recheck.WSL_DEFERRED_RECHECK_MAX_MS)
    expect([state.running.probes, state.sent]).toEqual([
      1,
      [['preflight:wslDistroRunning', 'Ubuntu']]
    ])

    await expectRefused(backend, WSL_R)
    await flush()
    state.running.probes = 0
    await expectRefused(backend, WSL_R)
    expect(state.running.probes).toBe(0)
    state.running.distros = ['Other', 'Ubuntu', 'OtherStop']
    main.launch.signalWslDistroLaunched('OtherStop')
    await flush()
    expect(backend.mainNotifies).toContainEqual({
      channel: 'wsl:distroLaunched',
      args: ['OtherStop']
    })
    await expectOk(backend, { worktreePath: WSL_R })
    expect(state.running.probes).toBe(1)
  } finally {
    disposeMain()
    await backend.close()
  }
  expect([state.app.listenerCount('browser-window-focus'), vi.getTimerCount()]).toEqual([0, 0])
  Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
  const calls = vi.fn(async () => null)
  const dispose = main.actions.forwardWslSignalsToBackend(
    { callRuntimeControl: calls },
    () => false
  )
  state.app.emit('browser-window-focus')
  main.launch.signalWslDistroLaunched('Ubuntu')
  expect([state.app.listenerCount('browser-window-focus'), calls.mock.calls.length]).toEqual([0, 0])
  dispose()
})
