import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MessageChannel } from 'node:worker_threads'
import type { BrowserWindow } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BackendPortRpc, type BackendPort } from '../../../shared/backend/backend-port-rpc'
import {
  BACKEND_RUNTIME_CONTROL_INVOKE_METHOD,
  BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD,
  BackendRuntimeControlInvokeParamsSchema,
  BackendRuntimeControlNotifyParamsSchema
} from '../../../shared/backend/backend-control-lane'
import {
  BACKEND_RUNTIME_CORE_IPC_HOST_METHOD,
  BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
  BACKEND_RUNTIME_CORE_IPC_NOTIFY_METHOD,
  BACKEND_RUNTIME_RPC_LIMITS,
  BackendRuntimeCoreIpcInvokeParamsSchema,
  BackendRuntimeCoreIpcNotifyParamsSchema
} from '../../../shared/backend/backend-runtime-contract'
import {
  LOCAL_EXECUTION_HOST_ID,
  toSshExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  WINDOW_OWNERSHIP_PAYLOAD_VERSION,
  workspaceIdentityOf,
  type WindowWorkspaceRef
} from '../../../shared/window-ownership/window-claims'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { createBackendCoreIpcHost } from '../../backend/backend-core-ipc-host'
import { installBackendWindowHost } from '../../backend/backend-window-host'
import { createBackendRuntimeForwarder } from '../../ipc/runtime-client/backend-runtime-forwarding'
import { installBackendWorktreeVisibility } from '../../ipc/runtime-client/backend-worktree-visibility'
import { buildWindowMenuState } from '../../startup/main-window/main-window-menu-state'
import { registerAppWindow, resetAppWindowRegistryForTests } from '../app-window-registry'
import { appWindowList } from '../window-list/app-window-list-coordinator'
import type { SecondaryAppWindowKind } from '../window-list/window-list-types'
import { notifyWindowTitleAgentStatusEvent } from '../window-title-status'
import { createBackendWindowHostBridge } from './backend-window-host-bridge'

type IpcFn = (event: unknown, ...args: unknown[]) => unknown

const harness = vi.hoisted(() => {
  const state: {
    ipcListeners: Map<string, Set<IpcFn>>
    webContentsById: Map<number, FakeWebContents>
    openedWindows: Map<string, FakeWindow>
    focusedWindow: FakeWindow | null
    translations: Record<string, string>
    i18nEmitter: EventEmitter | null
  } = {
    ipcListeners: new Map(),
    webContentsById: new Map(),
    openedWindows: new Map(),
    focusedWindow: null,
    translations: {},
    i18nEmitter: null
  }
  return state
})

class FakeWebContents extends EventEmitter {
  static nextId = 900
  readonly id = FakeWebContents.nextId++
  destroyed = false
  sent: { channel: string; payload: unknown }[] = []
  constructor() {
    super()
    harness.webContentsById.set(this.id, this)
  }
  isDestroyed = () => this.destroyed
  isCrashed = () => false
  send = (channel: string, payload: unknown) => void this.sent.push({ channel, payload })
}

class FakeWindow extends EventEmitter {
  static nextId = 400
  readonly id = FakeWindow.nextId++
  readonly webContents = new FakeWebContents()
  destroyed = false
  focused = false
  title = ''
  isDestroyed = () => this.destroyed
  isFocused = () => this.focused
  isMinimized = () => false
  isVisible = () => true
  restore = () => {}
  showInactive = () => {}
  show = () => void this.emit('show')
  focus = () => {
    this.focused = true
    harness.focusedWindow = this
    this.emit('focus')
  }
  getTitle = () => this.title
  setTitle = (next: string) => void (this.title = next)
  getNormalBounds = () => ({ x: 20, y: 20, width: 1000, height: 700 })
  getBounds = () => this.getNormalBounds()
  destroy = () => {
    if (!this.destroyed) {
      this.destroyed = true
      this.webContents.destroyed = true
      if (harness.focusedWindow === this) {
        harness.focusedWindow = null
      }
      this.emit('closed')
      this.webContents.emit('destroyed')
    }
  }
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise only the BrowserWindow subset on FakeWindow
const asWin = (w: FakeWindow): BrowserWindow => w as unknown as BrowserWindow
const regWin = (w: FakeWindow, kind: 'main' | SecondaryAppWindowKind, windowKey: string) =>
  registerAppWindow(asWin(w), { kind, restore: 'window-list', windowKey })

vi.mock('electron', async () => {
  const { EventEmitter: EE } = await import('node:events')
  return {
    app: Object.assign(new EE(), { isPackaged: false }),
    BrowserWindow: {
      getFocusedWindow: () => harness.focusedWindow,
      getAllWindows: () => [...harness.openedWindows.values()].filter((w) => !w.destroyed)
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
vi.mock('../../i18n/main-i18n', async () => {
  const { EventEmitter: EE } = await import('node:events')
  const emitter = new EE()
  harness.i18nEmitter = emitter
  return {
    mainI18n: emitter,
    translateMain: (key: string, fb: string, vars?: Record<string, string>) => {
      const tpl = harness.translations[key] ?? fb
      return vars ? tpl.replace('{{title}}', vars.title ?? '') : tpl
    }
  }
})
vi.mock('../app-window-factory', () => ({
  openAppWindow: (opts: { kind: SecondaryAppWindowKind; windowKey: string; title?: string }) => {
    const win = new FakeWindow()
    if (opts.title) {
      win.setTitle(opts.title)
    }
    regWin(win, opts.kind, opts.windowKey)
    harness.openedWindows.set(opts.windowKey, win)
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

function attachBackend(args: {
  readonly titleForRepo: () => string
  readonly mainActiveWorkspace: () => WindowWorkspaceRef | null
  readonly mainControl: (method: string, params: unknown) => Promise<unknown>
}) {
  const store = createStore()
  store.addRepo(
    makeRepo({ id: 'r1', path: testState.dir, kind: 'folder', displayName: args.titleForRepo() })
  )
  const runtime = new OrcaRuntimeService(store)
  const ws1 = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'folder::r1')
  runtime.windowOwnership.setPorts({
    catalog: {
      getMembershipInput: () => ({ rows: [] }),
      getRestoreCatalogSnapshot: () => ({
        registeredProjects: new Set(),
        existingFolderWorkspaces: new Set([ws1])
      }),
      hasProject: () => true,
      findWorkspaceRow: () => ({ exists: true, isArchived: false, isFolder: true }),
      getMainActiveWorkspace: () => args.mainActiveWorkspace(),
      getMainActiveRepoId: () => null,
      describeClaimTitle: () => args.titleForRepo(),
      describeClaimTitles: (claims) => claims.map(() => args.titleForRepo())
    }
  })
  const coreIpc = createBackendCoreIpcHost()
  const { port1, port2 } = new MessageChannel()
  const mainRpc = new BackendPortRpc(
    nodePort(port1),
    'desktop',
    args.mainControl,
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
      if (method === BACKEND_RUNTIME_CONTROL_INVOKE_METHOD) {
        return coreIpc.invoke(BackendRuntimeControlInvokeParamsSchema.parse(params), signal)
      }
      if (method === BACKEND_RUNTIME_CORE_IPC_NOTIFY_METHOD) {
        coreIpc.notify(BackendRuntimeCoreIpcNotifyParamsSchema.parse(params))
      }
      if (method === BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD) {
        coreIpc.notify(BackendRuntimeControlNotifyParamsSchema.parse(params))
      }
      return null
    },
    undefined,
    undefined,
    { limits: BACKEND_RUNTIME_RPC_LIMITS }
  )
  const host = installBackendWindowHost({
    runtime,
    store,
    registrar: coreIpc.registrar,
    callHost: (p) => backendRpc.call(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD, p)
  })
  return {
    runtime,
    mainRpc,
    disconnect() {
      host.dispose()
      coreIpc.dispose()
      backendRpc.close()
      mainRpc.close()
    }
  }
}

describe('backend-mode Window menu, localized labels, live OS titles, and restart replacement', () => {
  beforeEach(async () => {
    resetAppWindowRegistryForTests()
    appWindowList.dispose()
    harness.ipcListeners.clear()
    harness.webContentsById.clear()
    harness.openedWindows.clear()
    harness.focusedWindow = null
    harness.translations = {}
    testState.dir = await mkdtemp(join(tmpdir(), 'backend-win-menu-'))
  })

  afterEach(async () => {
    appWindowList.dispose()
    resetAppWindowRegistryForTests()
    await closeTestStores()
    if (testState.dir) {
      await rm(testState.dir, { recursive: true, force: true })
      testState.dir = ''
    }
  })

  it('forwards translated labels on window:visibility and refreshes on languageChanged', () => {
    const payloads: unknown[] = []
    const mainWin = new FakeWindow()
    regWin(mainWin, 'main', MAIN_WINDOW_KEY)
    const visibility = installBackendWorktreeVisibility({
      async callRuntimeControl(_method, params) {
        payloads.push(params)
        return null
      }
    })
    try {
      harness.translations = {
        'menu.mainWindow': 'Hauptfenster',
        'sidebar.windowMenu.floatingTerminal': 'Schwebendes Terminal'
      }
      visibility.connectionChanged(true)
      expect(payloads).toHaveLength(1)
      expect(payloads[0]).toMatchObject({
        channel: 'window:visibility',
        args: [{ labels: { mainWindow: 'Hauptfenster', floatingTerminal: 'Schwebendes Terminal' } }]
      })
      visibility.refresh()
      expect(payloads).toHaveLength(1)

      harness.translations = {
        'menu.mainWindow': 'Fenêtre principale',
        'sidebar.windowMenu.floatingTerminal': 'Terminal flottant'
      }
      harness.i18nEmitter?.emit('languageChanged', 'fr')
      expect(payloads).toHaveLength(2)
      expect(payloads[1]).toMatchObject({
        channel: 'window:visibility',
        args: [
          { labels: { mainWindow: 'Fenêtre principale', floatingTerminal: 'Terminal flottant' } }
        ]
      })
    } finally {
      visibility.dispose()
      mainWin.destroy()
    }
  })

  it('populates Window menu, routes Move Workspace / Move Back, updates live OS titles with glyphs, and replaces stale titles on backend restart', async () => {
    let activeRpc: BackendPortRpc | null = null
    let repoTitle = 'Alpha Repo'
    const wsRef: WindowWorkspaceRef = {
      hostId: LOCAL_EXECUTION_HOST_ID,
      workspaceKey: 'folder::r1'
    }
    let mainActive: WindowWorkspaceRef | null = wsRef
    const backendClient = {
      callRuntimeControl: async (m: string, p: unknown, s?: AbortSignal) =>
        activeRpc ? activeRpc.call(m, p, s) : Promise.reject(new Error('backend disconnected'))
    }
    const forwarder = createBackendRuntimeForwarder(backendClient)
    const bridge = createBackendWindowHostBridge({
      backend: backendClient,
      nativeSettings: null,
      isQuitting: () => false
    })
    const visibility = installBackendWorktreeVisibility(backendClient)
    await appWindowList.initialize(join(testState.dir, 'profile'))
    const mainWin = new FakeWindow()
    regWin(mainWin, 'main', MAIN_WINDOW_KEY)
    mainWin.focus()

    const wireAutoRelease = (win: FakeWindow) => {
      const [onReleased] = [...(harness.ipcListeners.get('ownership:released') ?? [])]
      const origSend = win.webContents.send
      win.webContents.send = (ch: string, payload: unknown) => {
        origSend(ch, payload)
        if (
          ch === 'ownership:release' &&
          typeof payload === 'object' &&
          payload &&
          'transferId' in payload
        ) {
          onReleased?.(
            { sender: win.webContents },
            { transferId: payload.transferId, heldInput: {} }
          )
        }
      }
    }
    wireAutoRelease(mainWin)

    const peer1 = attachBackend({
      titleForRepo: () => repoTitle,
      mainActiveWorkspace: () => mainActive,
      mainControl: forwarder.handleRuntimeControl
    })
    let peer2: ReturnType<typeof attachBackend> | null = null

    try {
      activeRpc = peer1.mainRpc
      visibility.connectionChanged(true)
      bridge.onBackendConnectionChanged(true, 'inc-1')
      peer1.runtime.noteWindowLayoutSubscriptionOpened(MAIN_WINDOW_KEY)

      const beforeMenu = buildWindowMenuState()
      expect(beforeMenu.canMoveWorkspaceToNewWindow).toBe(true)
      expect(beforeMenu.canMoveBackToMainWindow).toBe(false)
      beforeMenu.onMoveWorkspaceToNewWindow()
      await vi.waitFor(() => expect(harness.openedWindows.size).toBe(1))
      const [secKey, secWin] = [...harness.openedWindows.entries()][0]!
      wireAutoRelease(secWin)
      peer1.runtime.noteWindowLayoutSubscriptionOpened(secKey)

      await vi.waitFor(() => {
        expect(secWin.title).toBe('Alpha Repo — Orca')
        expect(buildWindowMenuState().secondaryWindows).toEqual([
          expect.objectContaining({ windowKey: secKey, label: 'Alpha Repo' })
        ])
      })

      const ws1 = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'folder::r1')
      notifyWindowTitleAgentStatusEvent({ paneKey: 'pane-1', state: 'working' }, ws1)
      expect(secWin.title).toBe('◌ Alpha Repo — Orca')
      notifyWindowTitleAgentStatusEvent({ paneKey: 'pane-1', state: 'done' }, ws1)
      expect(secWin.title).toBe('Alpha Repo — Orca')
      await bridge.handleAction({
        type: 'titles',
        titles: { [secKey]: 'Alpha Repo' },
        needsYou: [{ key: 'bot-needs-you/bot-1', ws: ws1 }]
      })
      expect(secWin.title).toBe('● Alpha Repo — Orca')
      await bridge.handleAction({
        type: 'titles',
        titles: { [secKey]: 'Alpha Repo' },
        needsYou: []
      })
      expect(secWin.title).toBe('Alpha Repo — Orca')
      appWindowList.setWindowPayload(secKey, {
        v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
        claims: [{ kind: 'workspace', ...wsRef }],
        view: { activeWorkspace: wsRef, activeRepoId: null }
      })
      const focusSpy = vi.spyOn(bridge.host.windows, 'focusWindow')
      buildWindowMenuState().secondaryWindows[0]?.onFocus()
      expect(focusSpy).toHaveBeenCalledWith(secKey, 'focus')
      secWin.focus()
      const secMenu = buildWindowMenuState()
      expect(secMenu.canMoveBackToMainWindow).toBe(true)
      expect(secMenu.canMoveWorkspaceToNewWindow).toBe(false)
      expect(secMenu.canMoveTabToNewWindow).toBe(true)
      secMenu.onFocusMainWindow()
      expect(focusSpy).toHaveBeenCalledWith(MAIN_WINDOW_KEY, 'focus')
      focusSpy.mockRestore()

      const tabWin = new FakeWindow()
      regWin(tabWin, 'tab', 'tab-win-1')
      tabWin.focus()
      const baseSnap = bridge.reader.claimsSnapshot()
      bridge.reader.update({
        ...baseSnap,
        splitByWorkspace: { [ws1]: [{ windowKey: 'tab-win-1', tabIds: ['tab-1'] }] }
      })
      expect(buildWindowMenuState().canMoveTabToNewWindow).toBe(false)
      bridge.reader.update({
        ...baseSnap,
        splitByWorkspace: { [ws1]: [{ windowKey: 'tab-win-1', tabIds: ['tab-1', 'tab-2'] }] }
      })
      expect(buildWindowMenuState().canMoveTabToNewWindow).toBe(true)
      expect(buildWindowMenuState().moveBackLandsOnlyInMain).toBe(true)
      const groupClaim = { kind: 'group', ...wsRef, groupId: 'g1' } as const
      bridge.reader.update({
        ...baseSnap,
        claims: [...baseSnap.claims, { windowKey: 'tab-win-1', claims: [groupClaim] }],
        ownerByWorkspace: { [ws1]: secKey }
      })
      expect(buildWindowMenuState().moveBackLandsOnlyInMain).toBe(false)
      bridge.reader.update(baseSnap)
      tabWin.destroy()

      mainWin.focus()
      const remoteHost = toSshExecutionHostId('ssh-box')
      mainActive = { hostId: remoteHost, workspaceKey: 'folder:remote-1' }
      buildWindowMenuState().onMoveWorkspaceToNewWindow()
      await vi.waitFor(() =>
        expect(mainWin.webContents.sent).toContainEqual({
          channel: 'ownership:moveRemoteFolderToNewWindow',
          payload: { hostId: remoteHost, workspaceKey: 'folder:remote-1' }
        })
      )
      mainActive = null
      buildWindowMenuState().onMoveWorkspaceToNewWindow()
      await vi.waitFor(() =>
        expect(mainWin.webContents.sent).toContainEqual({
          channel: 'ownership:moveFailed',
          payload: { workspaces: [], targetWindowKey: '', reason: 'no_active_workspace' }
        })
      )

      activeRpc = null
      visibility.connectionChanged(false)
      bridge.onBackendConnectionChanged(false)
      peer1.disconnect()

      repoTitle = 'Renamed After Restart'
      peer2 = attachBackend({
        titleForRepo: () => repoTitle,
        mainActiveWorkspace: () => mainActive,
        mainControl: forwarder.handleRuntimeControl
      })
      activeRpc = peer2.mainRpc
      peer2.runtime.noteWindowLayoutSubscriptionOpened(MAIN_WINDOW_KEY)
      peer2.runtime.noteWindowLayoutSubscriptionOpened(secKey)
      visibility.connectionChanged(true, true)
      bridge.onBackendConnectionChanged(true, 'inc-2')
      await vi.waitFor(() => {
        expect(secWin.title).toBe('Renamed After Restart — Orca')
        expect(buildWindowMenuState().secondaryWindows[0]?.label).toBe('Renamed After Restart')
      })

      secWin.focus()
      buildWindowMenuState().onMoveBackToMainWindow()
      await vi.waitFor(() => {
        expect(secWin.isDestroyed()).toBe(true)
        expect(buildWindowMenuState().secondaryWindows).toEqual([])
      })
    } finally {
      peer2?.disconnect()
      peer1.disconnect()
      visibility.dispose()
      bridge.dispose()
      forwarder.dispose()
      mainWin.destroy()
    }
  })
})
