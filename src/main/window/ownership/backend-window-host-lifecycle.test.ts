import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MessageChannel } from 'node:worker_threads'
import type { BrowserWindow, Display } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BackendPortRpc, type BackendPort } from '../../../shared/backend/backend-port-rpc'
import {
  BACKEND_RUNTIME_CORE_IPC_HOST_METHOD,
  BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
  BACKEND_RUNTIME_CORE_IPC_NOTIFY_METHOD,
  BACKEND_RUNTIME_RPC_LIMITS,
  BackendRuntimeCoreIpcInvokeParamsSchema,
  BackendRuntimeCoreIpcNotifyParamsSchema
} from '../../../shared/backend/backend-runtime-contract'
import { BACKEND_WINDOW_HOST_CORE_CHANNEL } from '../../../shared/backend/backend-window-host-contract'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  WINDOW_OWNERSHIP_PAYLOAD_VERSION,
  workspaceIdentityOf
} from '../../../shared/window-ownership/window-claims'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { getWindowOwnershipReader } from '../../runtime/window-ownership/window-ownership-reader'
import { createBackendCoreIpcHost } from '../../backend/backend-core-ipc-host'
import { installBackendWindowHost } from '../../backend/backend-window-host'
import { createBackendRuntimeForwarder } from '../../ipc/runtime-client/backend-runtime-forwarding'
import { installBackendWorktreeVisibility } from '../../ipc/runtime-client/backend-worktree-visibility'
import { mainProcessState } from '../../startup/main-process-state'
import { abortMainProcessQuit } from '../../startup/quit/main-process-quit'
import { registerAppWindow, resetAppWindowRegistryForTests } from '../app-window-registry'
import { quitAttemptCoordinator } from '../quit-attempt-coordinator'
import { appWindowList } from '../window-list/app-window-list-coordinator'
import { windowListFilePath } from '../window-list/window-list-persistence'
import {
  PERSISTED_WINDOW_LIST_VERSION,
  type PersistedWindowRecord,
  type SecondaryAppWindowKind
} from '../window-list/window-list-types'
import { createBackendWindowHostBridge } from './backend-window-host-bridge'
import { freezeWindowOwnershipForQuit } from './window-ownership-quit'

type IpcFn = (event: unknown, ...args: unknown[]) => unknown
type FakeDisplay = Pick<Display, 'id' | 'bounds' | 'workArea' | 'scaleFactor'>

const DISPLAY: FakeDisplay = {
  id: 1,
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  workArea: { x: 0, y: 25, width: 1920, height: 1055 },
  scaleFactor: 2
}

const harness = vi.hoisted(() => {
  const state: {
    ipcListeners: Map<string, Set<IpcFn>>
    webContentsById: Map<number, FakeWebContents>
    openedWindows: Map<string, FakeWindow>
    openCount: number
    onOpenWindow: ((key: string, win: FakeWindow) => void) | null
  } = {
    ipcListeners: new Map(),
    webContentsById: new Map(),
    openedWindows: new Map(),
    openCount: 0,
    onOpenWindow: null
  }
  return state
})

class FakeWebContents extends EventEmitter {
  static nextId = 700
  readonly id = FakeWebContents.nextId++
  destroyed = false
  crashed = false
  sent: { channel: string; payload: unknown }[] = []
  constructor() {
    super()
    harness.webContentsById.set(this.id, this)
  }
  isDestroyed = () => this.destroyed
  isCrashed = () => this.crashed
  send = (channel: string, payload: unknown) => void this.sent.push({ channel, payload })
}

class FakeWindow extends EventEmitter {
  static nextId = 200
  readonly id = FakeWindow.nextId++
  readonly webContents = new FakeWebContents()
  destroyed = false
  focused = false
  visible = true
  bounds = { x: 40, y: 50, width: 1000, height: 700 }
  emitGoneOnDestroy = false
  isDestroyed = () => this.destroyed
  isFocused = () => this.focused
  isMinimized = () => false
  isMaximized = () => false
  isFullScreen = () => false
  isVisible = () => this.visible
  restore = () => {}
  showInactive = () => {}
  show = () => void this.emit('show')
  focus = () => {
    this.focused = true
    this.emit('focus')
  }
  getNormalBounds = () => ({ ...this.bounds })
  getBounds = () => ({ ...this.bounds })
  paint = () => void this.emit('ready-to-show')
  close = () => {
    const event = {
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true
      }
    }
    this.emit('close', event)
    if (!event.defaultPrevented) {
      this.destroy()
    }
  }
  destroy = () => {
    if (!this.destroyed) {
      if (this.emitGoneOnDestroy) {
        this.webContents.crashed = true
        this.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 })
      }
      this.destroyed = true
      this.webContents.destroyed = true
      this.emit('closed')
      this.webContents.emit('destroyed')
    }
  }
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise only the BrowserWindow subset implemented on FakeWindow
const asWin = (w: FakeWindow): BrowserWindow => w as unknown as BrowserWindow
const regWin = (w: FakeWindow, kind: 'main' | SecondaryAppWindowKind, windowKey: string) =>
  registerAppWindow(asWin(w), { kind, restore: 'window-list', windowKey })

vi.mock('electron', async () => {
  const { EventEmitter: EE } = await import('node:events')
  return {
    app: Object.assign(new EE(), { quit: vi.fn(), isPackaged: false }),
    BrowserWindow: {
      getFocusedWindow: () => null,
      getAllWindows: () => [...harness.openedWindows.values()].filter((w) => !w.destroyed)
    },
    screen: {
      getAllDisplays: () => [DISPLAY],
      getDisplayMatching: () => DISPLAY
    },
    powerMonitor: Object.assign(new EE(), { isOnBatteryPower: () => false }),
    webContents: { fromId: (id: number) => harness.webContentsById.get(id) },
    ipcMain: {
      handle: () => {},
      removeHandler: () => {},
      on: (ch: string, fn: IpcFn) => {
        const set = harness.ipcListeners.get(ch) ?? new Set<IpcFn>()
        set.add(fn)
        harness.ipcListeners.set(ch, set)
      },
      removeListener: (ch: string, fn: IpcFn) => harness.ipcListeners.get(ch)?.delete(fn),
      removeAllListeners: (ch: string) => harness.ipcListeners.delete(ch)
    }
  }
})
vi.mock('../../i18n/main-i18n', () => ({ translateMain: (_k: string, fb: string) => fb }))
vi.mock('../app-window-factory', () => ({
  openAppWindow: (opts: { kind: SecondaryAppWindowKind; windowKey: string }) => {
    harness.openCount += 1
    const win = new FakeWindow()
    regWin(win, opts.kind, opts.windowKey)
    harness.openedWindows.set(opts.windowKey, win)
    harness.onOpenWindow?.(opts.windowKey, win)
    // Paint asynchronously so sequenced restore advances cleanly.
    queueMicrotask(() => win.paint())
    return asWin(win)
  }
}))
vi.mock('../../browser/guest-lifecycle/browser-main-window-readiness', () => ({
  watchBrowserWindowReadiness: vi.fn()
}))

const nodePort = (p: MessageChannel['port1']): BackendPort => ({
  postMessage: (m) => p.postMessage(m),
  onMessage: (fn) => (p.on('message', fn), () => p.off('message', fn)),
  onClose: (fn) => (p.on('close', fn), () => p.off('close', fn)),
  close: () => p.close()
})

const makeWorkspaceRecord = (windowKey: string, workspaceKey: string): PersistedWindowRecord => ({
  windowKey,
  kind: 'workspace',
  bounds: { x: 100, y: 100, width: 900, height: 650 },
  display: { id: 1 },
  payload: {
    v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
    claims: [{ kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey }],
    view: { activeWorkspace: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey }, activeRepoId: null }
  }
})

function attachBackendPeer(args: {
  readonly existingFolderWorkspaces: readonly string[]
  readonly mainControl: (method: string, params: unknown) => Promise<unknown>
}) {
  const store = createStore()
  for (const wsKey of args.existingFolderWorkspaces) {
    const id = wsKey.replace('folder::', '')
    store.addRepo(makeRepo({ id, path: join(testState.dir, id), kind: 'folder' }))
  }
  const markQuitPendingSpy = vi.spyOn(store, 'markQuitPending')
  const resumeQuitSpy = vi.spyOn(store, 'resumeAfterQuitAborted')
  const runtime = new OrcaRuntimeService(store)
  const existingFolders = new Set(
    args.existingFolderWorkspaces.map((k) => workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, k))
  )
  runtime.windowOwnership.setPorts({
    catalog: {
      getMembershipInput: () => ({ rows: [] }),
      getRestoreCatalogSnapshot: () => ({
        registeredProjects: new Set(),
        existingFolderWorkspaces: existingFolders
      }),
      hasProject: () => true,
      findWorkspaceRow: (hostId, workspaceKey) => ({
        exists: existingFolders.has(workspaceIdentityOf(hostId, workspaceKey)),
        isArchived: false
      }),
      getMainActiveWorkspace: () => null,
      getMainActiveRepoId: () => null
    }
  })
  const coreIpc = createBackendCoreIpcHost()
  const { port1, port2 } = new MessageChannel()
  const mainRpc = new BackendPortRpc(
    nodePort(port1),
    'desktop',
    (m, p) => args.mainControl(m, p),
    undefined,
    undefined,
    { limits: BACKEND_RUNTIME_RPC_LIMITS }
  )
  const backendRpc = new BackendPortRpc(
    nodePort(port2),
    'backend',
    async (method, params, signal) => {
      if (method === BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD) {
        return coreIpc.invoke(BackendRuntimeCoreIpcInvokeParamsSchema.parse(params), signal)
      }
      if (method === BACKEND_RUNTIME_CORE_IPC_NOTIFY_METHOD) {
        coreIpc.notify(BackendRuntimeCoreIpcNotifyParamsSchema.parse(params))
      }
      return null
    },
    undefined,
    undefined,
    { limits: BACKEND_RUNTIME_RPC_LIMITS }
  )
  const backendHost = installBackendWindowHost({
    runtime,
    store,
    registrar: coreIpc.registrar,
    callHost: (p) => backendRpc.call(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD, p)
  })
  return {
    runtime,
    store,
    markQuitPendingSpy,
    resumeQuitSpy,
    mainRpc,
    backendRpc,
    disconnect() {
      backendHost.dispose()
      coreIpc.dispose()
      backendRpc.close()
      mainRpc.close()
    }
  }
}

describe('backend window host restore, restart reseed, quit freeze, and crash guards', () => {
  let profileDir = ''

  beforeEach(async () => {
    resetAppWindowRegistryForTests()
    appWindowList.dispose()
    quitAttemptCoordinator.abortAttempt()
    mainProcessState.isQuitting = false
    harness.ipcListeners.clear()
    harness.webContentsById.clear()
    harness.openedWindows.clear()
    harness.openCount = 0
    harness.onOpenWindow = null
    testState.dir = await mkdtemp(join(tmpdir(), 'backend-win-life-'))
    profileDir = join(testState.dir, 'profile')
  })

  afterEach(async () => {
    appWindowList.dispose()
    resetAppWindowRegistryForTests()
    quitAttemptCoordinator.abortAttempt()
    mainProcessState.isQuitting = false
    await closeTestStores()
    if (testState.dir) {
      await rm(testState.dir, { recursive: true, force: true })
      testState.dir = ''
    }
  })

  it('restores secondary windows on startup once backend connects and preserves claims if backend disconnects mid-restore', async () => {
    const ws1 = 'folder::r1'
    const ws2 = 'folder::r2'
    const wsStale = 'folder::gone'
    const ws1Id = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, ws1)
    const ws2Id = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, ws2)
    const filePath = windowListFilePath(profileDir)
    await mkdir(profileDir, { recursive: true })
    await writeFile(
      filePath,
      JSON.stringify({
        version: PERSISTED_WINDOW_LIST_VERSION,
        windows: [
          {
            windowKey: MAIN_WINDOW_KEY,
            kind: 'main',
            bounds: { x: 0, y: 0, width: 1200, height: 800 },
            display: { id: 1 }
          },
          makeWorkspaceRecord('win-1', ws1),
          makeWorkspaceRecord('win-2', ws2),
          makeWorkspaceRecord('win-stale', wsStale)
        ]
      })
    )

    let activeRpc: BackendPortRpc | null = null
    const backendClient = {
      callRuntimeControl: (m: string, p: unknown, s?: AbortSignal) =>
        activeRpc ? activeRpc.call(m, p, s) : Promise.reject(new Error('backend disconnected'))
    }
    const forwarder = createBackendRuntimeForwarder(backendClient)
    const bridge = createBackendWindowHostBridge({
      backend: backendClient,
      nativeSettings: null,
      isQuitting: () => mainProcessState.isQuitting,
      onQuitAborted: abortMainProcessQuit
    })
    const visibility = installBackendWorktreeVisibility(backendClient)
    const windowListReady = appWindowList.initialize(profileDir)
    const mainWin = new FakeWindow()
    regWin(mainWin, 'main', MAIN_WINDOW_KEY)
    mainWin.paint()

    // Start restore before backend connects: must not prune window-list.json on disk.
    await bridge.restoreStartupWindows(asWin(mainWin), windowListReady)
    expect(harness.openCount).toBe(0)
    const persistedBefore = JSON.parse(await readFile(filePath, 'utf8'))
    expect(persistedBefore.windows).toHaveLength(4)

    // Connect backend inc-1, then disconnect mid-restore when win-1 opens.
    const peer1 = attachBackendPeer({
      existingFolderWorkspaces: [ws1, ws2],
      mainControl: forwarder.handleRuntimeControl
    })
    let disconnectedMidRestore = false
    harness.onOpenWindow = (key) => {
      if (key === 'win-1' && !disconnectedMidRestore) {
        disconnectedMidRestore = true
        activeRpc = null
        visibility.connectionChanged(false)
        bridge.onBackendConnectionChanged(false)
        peer1.disconnect()
      }
    }

    try {
      activeRpc = peer1.mainRpc
      visibility.connectionChanged(true, false)
      bridge.onBackendConnectionChanged(true, 'inc-1')
      await vi.waitFor(() => expect(harness.openedWindows.has('win-2')).toBe(true))
      expect(harness.openedWindows.has('win-1')).toBe(true)
      expect(harness.openedWindows.has('win-stale')).toBe(false)
      expect(harness.openCount).toBe(2)

      // Backend reconnects as inc-2 after mid-restore disconnect: reseeds both windows without duplicating them.
      const peer2 = attachBackendPeer({
        existingFolderWorkspaces: [ws1, ws2],
        mainControl: forwarder.handleRuntimeControl
      })
      try {
        activeRpc = peer2.mainRpc
        visibility.connectionChanged(true, true)
        bridge.onBackendConnectionChanged(true, 'inc-2')
        await vi.waitFor(() => {
          expect(peer2.runtime.windowOwnership.ownerOf(ws1Id)).toBe('win-1')
          expect(peer2.runtime.windowOwnership.ownerOf(ws2Id)).toBe('win-2')
          expect(getWindowOwnershipReader()?.ownerOf(ws1Id)).toBe('win-1')
          expect(getWindowOwnershipReader()?.ownerOf(ws2Id)).toBe('win-2')
        })
        expect(harness.openCount).toBe(2)
      } finally {
        peer2.disconnect()
      }
    } finally {
      peer1.disconnect()
      visibility.dispose()
      bridge.dispose()
      forwarder.dispose()
      mainWin.destroy()
    }
  })

  it('reseeds live secondary window claims across backend restart without duplicating windows, and clears stale reader if closed while down', async () => {
    const ws1 = 'folder::r1'
    const ws1Id = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, ws1)
    let activeRpc: BackendPortRpc | null = null
    const controlCalls: string[] = []
    const backendClient = {
      callRuntimeControl: (m: string, p: unknown, s?: AbortSignal) => {
        if (m === BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD) {
          const parsed = BackendRuntimeCoreIpcInvokeParamsSchema.safeParse(p)
          const first = parsed.success ? parsed.data.args[0] : undefined
          if (typeof first === 'object' && first !== null && 'call' in first) {
            controlCalls.push(String(first.call))
          }
        }
        return activeRpc
          ? activeRpc.call(m, p, s)
          : Promise.reject(new Error('backend disconnected'))
      }
    }
    const forwarder = createBackendRuntimeForwarder(backendClient)
    const bridge = createBackendWindowHostBridge({
      backend: backendClient,
      nativeSettings: null,
      isQuitting: () => mainProcessState.isQuitting,
      onQuitAborted: abortMainProcessQuit
    })
    const visibility = installBackendWorktreeVisibility(backendClient)
    const windowListReady = appWindowList.initialize(profileDir)
    const mainWin = new FakeWindow()
    regWin(mainWin, 'main', MAIN_WINDOW_KEY)
    mainWin.paint()

    const peer1 = attachBackendPeer({
      existingFolderWorkspaces: [ws1],
      mainControl: forwarder.handleRuntimeControl
    })
    let peer2: ReturnType<typeof attachBackendPeer> | null = null
    let peer3: ReturnType<typeof attachBackendPeer> | null = null
    try {
      activeRpc = peer1.mainRpc
      visibility.connectionChanged(true, false)
      bridge.onBackendConnectionChanged(true, 'inc-1')
      await bridge.restoreStartupWindows(asWin(mainWin), windowListReady)
      // Single-window startup sent 0 restore RPCs.
      expect(controlCalls).toEqual([])

      peer1.runtime.noteWindowLayoutSubscriptionOpened(MAIN_WINDOW_KEY)
      const [onReleased] = [...(harness.ipcListeners.get('ownership:released') ?? [])]
      const origMainSend = mainWin.webContents.send
      mainWin.webContents.send = (ch: string, payload: unknown) => {
        origMainSend(ch, payload)
        if (
          ch === 'ownership:release' &&
          typeof payload === 'object' &&
          payload &&
          'transferId' in payload
        ) {
          onReleased?.(
            { sender: mainWin.webContents },
            { transferId: payload.transferId, heldInput: {} }
          )
        }
      }
      const claimPromise = peer1.runtime.windowOwnership.claim(
        { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: ws1 },
        'new-window',
        { cause: 'user' }
      )
      await vi.waitFor(() => expect(harness.openCount).toBe(1))
      const [secKey, secWin] = [...harness.openedWindows.entries()][0]!
      peer1.runtime.noteWindowLayoutSubscriptionOpened(secKey)
      expect(await claimPromise).toEqual({ ok: true, windowKey: secKey })
      await vi.waitFor(() => expect(getWindowOwnershipReader()?.ownerOf(ws1Id)).toBe(secKey))

      // Backend crashes and restarts as inc-2: live secondary keeps claim with zero duplicate windows.
      activeRpc = null
      visibility.connectionChanged(false)
      bridge.onBackendConnectionChanged(false)
      peer1.disconnect()

      peer2 = attachBackendPeer({
        existingFolderWorkspaces: [ws1],
        mainControl: forwarder.handleRuntimeControl
      })
      activeRpc = peer2.mainRpc
      visibility.connectionChanged(true, true)
      bridge.onBackendConnectionChanged(true, 'inc-2')
      await vi.waitFor(() => {
        expect(peer2!.runtime.windowOwnership.ownerOf(ws1Id)).toBe(secKey)
        expect(getWindowOwnershipReader()?.ownerOf(ws1Id)).toBe(secKey)
      })
      expect(harness.openCount).toBe(1)

      // Backend drops again; secondary closes while backend is down; inc-3 clears stale reader with 0 restore RPCs.
      activeRpc = null
      visibility.connectionChanged(false)
      bridge.onBackendConnectionChanged(false)
      peer2.disconnect()
      secWin.close()
      await vi.waitFor(() => expect(secWin.isDestroyed()).toBe(true))

      const callsBeforeInc3 = controlCalls.length
      peer3 = attachBackendPeer({
        existingFolderWorkspaces: [ws1],
        mainControl: forwarder.handleRuntimeControl
      })
      activeRpc = peer3.mainRpc
      visibility.connectionChanged(true, true)
      bridge.onBackendConnectionChanged(true, 'inc-3')
      await vi.waitFor(() => {
        expect(getWindowOwnershipReader()?.ownerOf(ws1Id)).toBe(MAIN_WINDOW_KEY)
        expect(getWindowOwnershipReader()?.hasNonMainOwners?.()).toBe(false)
      })
      expect(controlCalls.slice(callsBeforeInc3)).toEqual([])
    } finally {
      peer3?.disconnect()
      peer2?.disconnect()
      peer1.disconnect()
      visibility.dispose()
      bridge.dispose()
      forwarder.dispose()
      mainWin.destroy()
    }
  })

  it('forwards quit freeze/abort, clears isQuitting when secondary cancels quit, and enforces crash-edge guards', async () => {
    const ws1 = 'folder::r1'
    const ws1Id = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, ws1)
    let activeRpc: BackendPortRpc | null = null
    const backendClient = {
      callRuntimeControl: (m: string, p: unknown, s?: AbortSignal) =>
        activeRpc ? activeRpc.call(m, p, s) : Promise.reject(new Error('backend disconnected'))
    }
    const forwarder = createBackendRuntimeForwarder(backendClient)
    const bridge = createBackendWindowHostBridge({
      backend: backendClient,
      nativeSettings: null,
      isQuitting: () => mainProcessState.isQuitting,
      onQuitAborted: abortMainProcessQuit
    })
    const visibility = installBackendWorktreeVisibility(backendClient)
    const windowListReady = appWindowList.initialize(profileDir)
    const mainWin = new FakeWindow()
    regWin(mainWin, 'main', MAIN_WINDOW_KEY)
    mainWin.paint()

    const peer = attachBackendPeer({
      existingFolderWorkspaces: [ws1],
      mainControl: forwarder.handleRuntimeControl
    })
    const crashSpy = vi.spyOn(peer.runtime.windowOwnership, 'handleWindowRendererGone')
    try {
      activeRpc = peer.mainRpc
      visibility.connectionChanged(true, false)
      bridge.onBackendConnectionChanged(true, 'inc-1')
      await bridge.restoreStartupWindows(asWin(mainWin), windowListReady)
      peer.runtime.noteWindowLayoutSubscriptionOpened(MAIN_WINDOW_KEY)
      const [onReleased] = [...(harness.ipcListeners.get('ownership:released') ?? [])]
      const origMainSend = mainWin.webContents.send
      mainWin.webContents.send = (ch: string, payload: unknown) => {
        origMainSend(ch, payload)
        if (
          ch === 'ownership:release' &&
          typeof payload === 'object' &&
          payload &&
          'transferId' in payload
        ) {
          onReleased?.(
            { sender: mainWin.webContents },
            { transferId: payload.transferId, heldInput: {} }
          )
        }
      }
      const claimPromise = peer.runtime.windowOwnership.claim(
        { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: ws1 },
        'new-window',
        { cause: 'user' }
      )
      await vi.waitFor(() => expect(harness.openCount).toBe(1))
      const [secKey, secWin] = [...harness.openedWindows.entries()][0]!
      peer.runtime.noteWindowLayoutSubscriptionOpened(secKey)
      expect(await claimPromise).toEqual({ ok: true, windowKey: secKey })

      const flushBackend = () =>
        backendClient.callRuntimeControl(BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD, {
          channel: BACKEND_WINDOW_HOST_CORE_CHANNEL,
          senderId: 0,
          args: [{ call: 'settled' }]
        })
      // Let the claim's fire-and-forget focus action land before simulating clean-exit.
      await flushBackend()

      // 1. Guard: clean-exit must not trigger crash recovery or release claims.
      secWin.webContents.crashed = true
      secWin.webContents.emit('render-process-gone', {}, { reason: 'clean-exit', exitCode: 0 })
      await flushBackend()
      expect(crashSpy).toHaveBeenCalledTimes(0)
      expect(peer.runtime.windowOwnership.ownerOf(ws1Id)).toBe(secKey)
      secWin.webContents.crashed = false
      secWin.webContents.emit('did-finish-load')

      // 2. Quit freeze forwards to backend; crash during quit is ignored; secondary cancel clears isQuitting & thaws.
      mainProcessState.isQuitting = true
      quitAttemptCoordinator.beginAttempt()
      appWindowList.freezeAndFlushForQuit()
      freezeWindowOwnershipForQuit()
      await vi.waitFor(() => {
        expect(peer.runtime.windowOwnership.isFrozenForQuit()).toBe(true)
        expect(peer.markQuitPendingSpy).toHaveBeenCalledTimes(1)
      })

      secWin.webContents.crashed = true
      secWin.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 })
      await flushBackend()
      expect(crashSpy).toHaveBeenCalledTimes(0)
      expect(peer.runtime.windowOwnership.ownerOf(ws1Id)).toBe(secKey)
      secWin.webContents.crashed = false
      secWin.webContents.emit('did-finish-load')

      // Secondary cancels quit -> abortMainProcessQuit clears mainProcessState.isQuitting & sends quitFreeze(false).
      secWin.close()
      const closeReq = secWin.webContents.sent.find((m) => m.channel === 'window:close-requested')
      expect(closeReq).toBeDefined()
      const requestId =
        typeof closeReq?.payload === 'object' && closeReq.payload && 'requestId' in closeReq.payload
          ? closeReq.payload.requestId
          : 1
      for (const fn of harness.ipcListeners.get('window:close-request-received') ?? []) {
        fn({ sender: secWin.webContents }, requestId)
      }
      for (const fn of harness.ipcListeners.get('window:close-cancelled') ?? []) {
        fn({ sender: secWin.webContents })
      }
      expect(mainProcessState.isQuitting).toBe(false)
      await vi.waitFor(() => {
        expect(peer.runtime.windowOwnership.isFrozenForQuit()).toBe(false)
        expect(peer.resumeQuitSpy).toHaveBeenCalledTimes(1)
      })

      // 3. Guard: bypassCloseKeys during programmatic destroyWindow suppresses crash recovery.
      secWin.emitGoneOnDestroy = true
      bridge.host.windows.destroyWindow(secKey)
      await flushBackend()
      expect(crashSpy).toHaveBeenCalledTimes(0)

      // 4. Genuine crash while not quitting releases claims back to main and destroys the secondary window.
      const claim2 = peer.runtime.windowOwnership.claim(
        { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: ws1 },
        'new-window',
        { cause: 'user' }
      )
      await vi.waitFor(() => expect(harness.openCount).toBe(2))
      const [secKey2, secWin2] = [...harness.openedWindows.entries()][1]!
      peer.runtime.noteWindowLayoutSubscriptionOpened(secKey2)
      expect(await claim2).toEqual({ ok: true, windowKey: secKey2 })
      await flushBackend()

      secWin2.webContents.crashed = true
      secWin2.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 })
      await vi.waitFor(() => {
        expect(crashSpy).toHaveBeenCalledTimes(1)
        expect(peer.runtime.windowOwnership.ownerOf(ws1Id)).toBe(MAIN_WINDOW_KEY)
        expect(getWindowOwnershipReader()?.ownerOf(ws1Id)).toBe(MAIN_WINDOW_KEY)
        expect(secWin2.isDestroyed()).toBe(true)
      })
    } finally {
      peer.disconnect()
      visibility.dispose()
      bridge.dispose()
      forwarder.dispose()
      mainWin.destroy()
    }
  })
})
