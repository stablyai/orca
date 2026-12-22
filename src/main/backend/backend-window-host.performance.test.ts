// Perf contract + cross-process state-machine & round-trip test for backend-window-host (Items 1801, 1802, 1897).
// Guarantees: 0 visibility messages on duplicate focus/visibility/companion events (N=10, 10N=100),
// 0 extra titles RPCs on unchanged title ticks (N=10, 10N=100),
// constant 2 control RPCs on backend-restart reseed across N=5 and 10N=50 secondary windows,
// guarded crash/unregister releases, plus real MessagePort round trip.

import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MessageChannel } from 'node:worker_threads'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BackendPortRpc, type BackendPort } from '../../shared/backend/backend-port-rpc'
import {
  BACKEND_RUNTIME_CONTROL_INVOKE_METHOD,
  BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD,
  BackendRuntimeControlInvokeParamsSchema,
  BackendRuntimeControlNotifyParamsSchema
} from '../../shared/backend/backend-control-lane'
import {
  BACKEND_RUNTIME_CORE_IPC_HOST_METHOD,
  BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
  BACKEND_RUNTIME_CORE_IPC_NOTIFY_METHOD,
  BACKEND_RUNTIME_RPC_LIMITS,
  BackendRuntimeCoreIpcInvokeParamsSchema,
  BackendRuntimeCoreIpcNotifyParamsSchema
} from '../../shared/backend/backend-runtime-contract'
import { BACKEND_WINDOW_HOST_CORE_CHANNEL } from '../../shared/backend/backend-window-host-contract'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  WINDOW_OWNERSHIP_PAYLOAD_VERSION,
  workspaceIdentityOf
} from '../../shared/window-ownership/window-claims'
import { OWNERSHIP_HELD_INPUT_SETTLED_CHANNEL } from '../../shared/window-ownership/window-ownership-contracts'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { getWindowOwnershipReader } from '../runtime/window-ownership/window-ownership-reader'
import { registerAppWindow, resetAppWindowRegistryForTests } from '../window/app-window-registry'
import type { SecondaryAppWindowKind } from '../window/window-list/window-list-types'

type IpcFn = (event: unknown, ...args: unknown[]) => unknown

const harness = vi.hoisted(() => ({
  ipcListeners: new Map<string, Set<IpcFn>>(),
  webContentsById: new Map<number, FakeWebContents>(),
  openedWindows: new Map<string, FakeWindow>(),
  actionLog: new Array<string>(),
  snapshotRecords: new Array<{
    windowKey: string
    kind: 'main' | SecondaryAppWindowKind
    bounds: null
    display: null
    payload?: unknown
  }>()
}))

const transferIdOf = (p: unknown): string =>
  typeof p === 'object' && p !== null && 'transferId' in p && typeof p.transferId === 'string'
    ? p.transferId
    : ''

class FakeWebContents extends EventEmitter {
  static nextId = 500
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
  static nextId = 10
  readonly id = FakeWindow.nextId++
  readonly webContents = new FakeWebContents()
  destroyed = false
  focused = false
  isDestroyed = () => this.destroyed
  isFocused = () => this.focused
  isMinimized = () => false
  isVisible = () => true
  restore = () => {}
  showInactive = () => {}
  show = () => void this.emit('show')
  focus = () => {
    this.focused = true
    this.emit('focus')
  }
  blur = () => {
    this.focused = false
    this.emit('blur')
  }
  getNormalBounds = () => ({ x: 10, y: 20, width: 1000, height: 700 })
  getBounds = () => this.getNormalBounds()
  destroy = () => {
    if (!this.destroyed) {
      this.destroyed = true
      this.webContents.destroyed = true
      this.emit('closed')
      this.webContents.emit('destroyed')
    }
  }
}

type AppWinArg = Parameters<typeof registerAppWindow>[0]
type AppWinOpts = Parameters<typeof registerAppWindow>[1]
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise only the BrowserWindow subset on FakeWindow
const asWin = (w: FakeWindow): AppWinArg => w as unknown as AppWinArg
const regWin = (w: FakeWindow, kind: AppWinOpts['kind'], windowKey: string) =>
  registerAppWindow(asWin(w), {
    kind,
    restore: kind === 'dashboard' ? 'none' : 'window-list',
    windowKey
  })

vi.mock('electron', async () => {
  const { EventEmitter: EE } = await import('node:events')
  return {
    BrowserWindow: { getFocusedWindow: () => null, getAllWindows: () => [] },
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
vi.mock('../i18n/main-i18n', async () => {
  const { EventEmitter: EE } = await import('node:events')
  return { mainI18n: new EE(), translateMain: (_k: string, fb: string) => fb }
})
vi.mock('../window/app-window-factory', () => ({
  openAppWindow: (opts: { kind: SecondaryAppWindowKind; windowKey: string }) => {
    harness.actionLog.push(`open:${opts.windowKey}`)
    const win = new FakeWindow()
    regWin(win, opts.kind, opts.windowKey)
    harness.openedWindows.set(opts.windowKey, win)
    return asWin(win)
  }
}))
vi.mock('../browser/guest-lifecycle/browser-main-window-readiness', () => ({
  watchBrowserWindowReadiness: vi.fn()
}))
vi.mock('../window/window-list/app-window-list-coordinator', () => ({
  appWindowList: {
    setWindowPayload: vi.fn((k: string, p: unknown) =>
      harness.actionLog.push(`payload:${k}:${p ? 'set' : 'clear'}`)
    ),
    getWindowPayload: () => undefined,
    snapshot: () => harness.snapshotRecords,
    restoreSecondaryWindowsAfterPrimary: vi.fn(async () => ({
      restoredKeys: [],
      failedKeys: [],
      skippedKeys: [],
      aborted: false
    })),
    registerRestoreFilter: () => () => {},
    registerSecondaryWindowOpener: () => () => {},
    ui: { get: () => undefined, seed: vi.fn(), clear: vi.fn(), update: vi.fn() }
  }
}))

import { createBackendRuntimeForwarder } from '../ipc/runtime-client/backend-runtime-forwarding'
import { installBackendWorktreeVisibility } from '../ipc/runtime-client/backend-worktree-visibility'
import { createBackendWindowHostBridge } from '../window/ownership/backend-window-host-bridge'
import { createBackendCoreIpcHost } from './backend-core-ipc-host'
import { installBackendWindowHost } from './backend-window-host'

const nodePort = (p: MessageChannel['port1']): BackendPort => ({
  postMessage: (m) => p.postMessage(m),
  onMessage: (fn) => (p.on('message', fn), () => p.off('message', fn)),
  onClose: (fn) => (p.on('close', fn), () => p.off('close', fn)),
  close: () => p.close()
})

describe('backend window host scaling contract and cross-process round trip', () => {
  beforeEach(() => {
    resetAppWindowRegistryForTests()
    harness.ipcListeners.clear()
    harness.webContentsById.clear()
    harness.openedWindows.clear()
    harness.actionLog.length = 0
    harness.snapshotRecords.length = 0
  })

  afterEach(async () => {
    resetAppWindowRegistryForTests()
    await closeTestStores()
    if (testState.dir) {
      await rm(testState.dir, { recursive: true, force: true })
      testState.dir = ''
    }
  })

  it('emits 0 window:visibility messages on duplicate focus/visibility/companion events at N=10 and 10N=100', () => {
    let sent = 0
    const mainWin = new FakeWindow()
    const secWin = new FakeWindow()
    regWin(mainWin, 'main', MAIN_WINDOW_KEY)
    regWin(secWin, 'workspace', 'win-sec')
    const visibility = installBackendWorktreeVisibility({
      async callRuntimeControl() {
        sent += 1
        return null
      }
    })
    try {
      visibility.connectionChanged(true)
      mainWin.focus()
      const baseline = sent
      const burst = (n: number): number => {
        const before = sent
        for (let i = 0; i < n; i++) {
          mainWin.focus()
          mainWin.show()
          const companion = new FakeWindow()
          regWin(companion, 'dashboard', 'dashboard')
          companion.focus()
          companion.destroy()
        }
        return sent - before
      }
      expect(burst(10)).toBe(0)
      expect(burst(100)).toBe(0)
      expect(sent).toBe(baseline)
      mainWin.blur()
      secWin.focus()
      expect(sent - baseline).toBe(2)
    } finally {
      visibility.dispose()
      secWin.destroy()
      mainWin.destroy()
    }
  })

  it('sends constant O(1) control RPCs (2) on backend-restart reseed for N=5 and 10N=50 secondary windows', async () => {
    const measureReseed = async (windowCount: number): Promise<number> => {
      resetAppWindowRegistryForTests()
      const calls: string[] = []
      const mainWin = new FakeWindow()
      regWin(mainWin, 'main', MAIN_WINDOW_KEY)
      const secondaries: FakeWindow[] = []
      harness.snapshotRecords.length = 0
      harness.snapshotRecords.push({
        windowKey: MAIN_WINDOW_KEY,
        kind: 'main',
        bounds: null,
        display: null
      })
      for (let i = 0; i < windowCount; i++) {
        const key = `win-reseed-${i}`
        const win = new FakeWindow()
        regWin(win, 'workspace', key)
        secondaries.push(win)
        harness.snapshotRecords.push({
          windowKey: key,
          kind: 'workspace',
          bounds: null,
          display: null,
          payload: {
            v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
            claims: [
              { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: `folder::r-${i}` }
            ],
            view: { activeWorkspace: null, activeRepoId: null }
          }
        })
      }
      const bridge = createBackendWindowHostBridge({
        backend: {
          async callRuntimeControl(method, params) {
            expect(method).toBe(BACKEND_RUNTIME_CONTROL_INVOKE_METHOD)
            const parsed = BackendRuntimeControlInvokeParamsSchema.safeParse(params)
            const first = parsed.success ? parsed.data.args[0] : undefined
            const call =
              typeof first === 'object' && first !== null && 'call' in first
                ? String(first.call)
                : 'unknown'
            calls.push(call)
            return call === 'restore' ? { restorable: [] } : null
          }
        },
        nativeSettings: null,
        isQuitting: () => false
      })
      try {
        bridge.onBackendConnectionChanged(true, `inc-${windowCount}`)
        await vi.waitFor(() => expect(calls).toEqual(['restore', 'finishRestore']))
        // Duplicate connect for the same incarnation emits 0 additional RPCs.
        bridge.onBackendConnectionChanged(true, `inc-${windowCount}`)
        await Promise.resolve()
        return calls.length
      } finally {
        bridge.dispose()
        secondaries.forEach((w) => w.destroy())
        mainWin.destroy()
      }
    }

    expect(await measureReseed(5)).toBe(2)
    expect(await measureReseed(50)).toBe(2)
  })

  it('emits 0 extra titles RPCs on unchanged title ticks at N=10 and 10N=100, and 1 when a title changes', async () => {
    testState.dir = await mkdtemp(join(tmpdir(), 'backend-win-titles-perf-'))
    const store = createStore()
    store.addRepo(
      makeRepo({ id: 'repo-1', path: testState.dir, kind: 'folder', displayName: 'Alpha' })
    )
    const runtime = new OrcaRuntimeService(store)
    const wsKey = 'folder::repo-1'
    runtime.windowOwnership.setPorts({
      catalog: {
        getMembershipInput: () => ({ rows: [] }),
        getRestoreCatalogSnapshot: () => ({
          registeredProjects: new Set(),
          existingFolderWorkspaces: new Set()
        }),
        hasProject: () => true,
        findWorkspaceRow: () => ({ exists: true, isArchived: false }),
        getMainActiveWorkspace: () => null,
        getMainActiveRepoId: () => null,
        describeClaimTitle: () => store.getRepos()[0]?.displayName ?? 'Alpha',
        describeClaimTitles: (claims) =>
          claims.map(() => store.getRepos()[0]?.displayName ?? 'Alpha')
      }
    })
    const coreIpc = createBackendCoreIpcHost()
    let titleActions = 0
    let lastTitles: Record<string, string> | null = null
    const host = installBackendWindowHost({
      runtime,
      store,
      registrar: coreIpc.registrar,
      callHost: async (p) => {
        if (p.op === 'window' && p.action.type === 'open') {
          const { windowKey, kind } = p.action.request
          queueMicrotask(() => runtime.noteWindowLayoutSubscriptionOpened(windowKey))
          return {
            ok: true,
            row: {
              windowKey,
              kind,
              rendererId: 22,
              windowId: 22,
              crashed: false,
              focused: false
            }
          }
        }
        if (p.op === 'window' && p.action.type === 'release') {
          return {
            rendererId: 1,
            response: { transferId: p.action.request.transferId, heldInput: {} }
          }
        }
        if (p.op === 'window' && p.action.type === 'titles') {
          titleActions += 1
          lastTitles = p.action.titles
        }
        return null
      }
    })
    try {
      coreIpc.notify({
        channel: 'window:visibility',
        senderId: 0,
        args: [
          {
            live: true,
            visible: true,
            focused: true,
            battery: false,
            windows: [
              {
                windowKey: MAIN_WINDOW_KEY,
                kind: 'main',
                rendererId: 1,
                windowId: 1,
                crashed: false,
                focused: true
              }
            ]
          }
        ]
      })
      runtime.noteWindowLayoutSubscriptionOpened(MAIN_WINDOW_KEY)
      const claimed = await runtime.windowOwnership.claim(
        { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: wsKey },
        'new-window',
        { cause: 'user' }
      )
      expect(claimed.ok).toBe(true)
      const secKey = claimed.ok ? claimed.windowKey : ''
      await vi.waitFor(() => expect(lastTitles?.[secKey]).toBe('Alpha'))

      const baseline = titleActions
      const tickUnchanged = (n: number): number => {
        const before = titleActions
        for (let i = 0; i < n; i++) {
          store.updateRepo({ id: 'repo-1' }, { displayName: 'Alpha' })
        }
        return titleActions - before
      }
      expect(tickUnchanged(10)).toBe(0)
      expect(tickUnchanged(100)).toBe(0)
      expect(titleActions).toBe(baseline)

      store.updateRepo({ id: 'repo-1' }, { displayName: 'Beta' })
      await vi.waitFor(() => expect(lastTitles?.[secKey]).toBe('Beta'))
      expect(titleActions).toBe(baseline + 1)
    } finally {
      host.dispose()
      coreIpc.dispose()
    }
  })

  it('triggers 0 releases on focus-only or unguarded crashed rows, and 1 per unregister or guarded rendererGone', async () => {
    testState.dir = await mkdtemp(join(tmpdir(), 'backend-win-diff-'))
    const runtime = new OrcaRuntimeService(createStore())
    const coreIpc = createBackendCoreIpcHost()
    const actions: unknown[] = []
    const host = installBackendWindowHost({
      runtime,
      registrar: coreIpc.registrar,
      callHost: async (p) => void actions.push(p)
    })
    const unregSpy = vi.spyOn(runtime.windowOwnership, 'handleWindowUnregistered')
    const crashSpy = vi.spyOn(runtime.windowOwnership, 'handleWindowRendererGone')
    const push = (rows: [string, number, boolean, boolean][]) =>
      coreIpc.notify({
        channel: 'window:visibility',
        senderId: 0,
        args: [
          {
            live: true,
            visible: true,
            focused: rows.some((r) => r[3]),
            battery: false,
            windows: rows.map(([windowKey, rendererId, crashed, focused]) => ({
              windowKey,
              kind: windowKey === MAIN_WINDOW_KEY ? 'main' : 'workspace',
              rendererId,
              windowId: rendererId,
              crashed,
              focused
            }))
          }
        ]
      })
    try {
      push([
        [MAIN_WINDOW_KEY, 1, false, true],
        ['win-1', 2, false, false],
        ['win-2', 3, false, false]
      ])
      for (let i = 0; i < 20; i++) {
        push([
          [MAIN_WINDOW_KEY, 1, false, i % 2 === 0],
          ['win-1', 2, false, i % 2 === 1],
          ['win-2', 3, false, false]
        ])
      }
      expect(unregSpy).toHaveBeenCalledTimes(0)
      expect(crashSpy).toHaveBeenCalledTimes(0)
      expect(actions).toHaveLength(0)
      // Raw crashed flag in visibility does not fire crash recovery without main's crash-watcher guards.
      for (let i = 0; i < 5; i++) {
        push([
          [MAIN_WINDOW_KEY, 1, false, i % 2 === 0],
          ['win-1', 2, true, false],
          ['win-2', 3, false, false]
        ])
      }
      expect(crashSpy).toHaveBeenCalledTimes(0)
      await coreIpc.invoke(
        {
          channel: BACKEND_WINDOW_HOST_CORE_CHANNEL,
          senderId: 0,
          args: [{ call: 'rendererGone', args: { windowKey: 'win-1', rendererId: 2 } }]
        },
        new AbortController().signal
      )
      expect(crashSpy).toHaveBeenCalledTimes(1)
      expect(crashSpy).toHaveBeenCalledWith('win-1', 2)
      push([
        [MAIN_WINDOW_KEY, 1, false, true],
        ['win-1', 2, true, false]
      ])
      expect(unregSpy).toHaveBeenCalledTimes(1)
      expect(unregSpy).toHaveBeenCalledWith('win-2')
    } finally {
      host.dispose()
      coreIpc.dispose()
    }
  })

  it('completes open -> release with plain heldInput -> heldInputSettled -> changed mirror -> closing -> unavailable close over MessagePort', async () => {
    testState.dir = await mkdtemp(join(tmpdir(), 'backend-win-rt-'))
    const store = createStore()
    store.addRepo(makeRepo({ id: 'repo-1', path: testState.dir, kind: 'folder' }))
    const runtime = new OrcaRuntimeService(store)
    const wsKey = 'folder::repo-1'
    const wsId = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, wsKey)
    const delivered: { ptyId: string; target: string; data: string }[] = []

    runtime.windowOwnership.setPorts({
      catalog: {
        getMembershipInput: () => ({ rows: [] }),
        getRestoreCatalogSnapshot: () => ({
          registeredProjects: new Set(),
          existingFolderWorkspaces: new Set()
        }),
        hasProject: () => true,
        findWorkspaceRow: () => ({ exists: true, isArchived: false }),
        getMainActiveWorkspace: () => null,
        getMainActiveRepoId: () => null
      },
      ptys: {
        movePtyToWindow: (ptyId, target, held) => {
          for (const seg of held ?? []) {
            delivered.push({ ptyId, target, data: seg.data })
            seg.onSettled?.(true)
          }
          return true
        },
        bindPtyToWindow: () => {},
        clearPtyHolder: () => {}
      }
    })
    runtime.windowOwnership.bindPty('pty-1', wsId)

    const coreIpc = createBackendCoreIpcHost()
    const { port1, port2 } = new MessageChannel()
    let mainControl: ((method: string, params: unknown) => Promise<unknown>) | undefined
    const mainRpc = new BackendPortRpc(
      nodePort(port1),
      'desktop',
      (m, p) => mainControl!(m, p),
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
    const backendClient = {
      callRuntimeControl: (m: string, p: unknown, s?: AbortSignal) => mainRpc.call(m, p, s)
    }
    const forwarder = createBackendRuntimeForwarder(backendClient)
    mainControl = forwarder.handleRuntimeControl
    const bridge = createBackendWindowHostBridge({
      backend: backendClient,
      nativeSettings: null,
      isQuitting: () => false
    })
    const visibility = installBackendWorktreeVisibility(backendClient)
    const backendHost = installBackendWindowHost({
      runtime,
      registrar: coreIpc.registrar,
      callHost: (p) => backendRpc.call(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD, p)
    })
    const mainWin = new FakeWindow()
    regWin(mainWin, 'main', MAIN_WINDOW_KEY)

    try {
      visibility.connectionChanged(true)
      runtime.noteWindowLayoutSubscriptionOpened(MAIN_WINDOW_KEY)
      let transferId = ''
      const [onReleased] = [...(harness.ipcListeners.get('ownership:released') ?? [])]
      const origMainSend = mainWin.webContents.send
      mainWin.webContents.send = (channel: string, payload: unknown) => {
        origMainSend(channel, payload)
        if (channel === 'ownership:release') {
          transferId = transferIdOf(payload)
          onReleased?.(
            { sender: mainWin.webContents },
            {
              transferId,
              heldInput: { 'pty-1': [{ data: 'ls\n', inputKind: 'driving', ackId: 'ack-1' }] }
            }
          )
        }
      }

      const claim1 = runtime.windowOwnership.claim(
        { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: wsKey },
        'new-window',
        { cause: 'user' }
      )
      await vi.waitFor(() => expect(harness.openedWindows.size).toBe(1))
      const [secKey, secWin] = [...harness.openedWindows.entries()][0]!
      runtime.noteWindowLayoutSubscriptionOpened(secKey)
      expect(await claim1).toEqual({ ok: true, windowKey: secKey })

      expect(harness.actionLog.indexOf(`payload:${secKey}:set`)).toBeGreaterThanOrEqual(0)
      expect(harness.actionLog.indexOf(`payload:${secKey}:set`)).toBeLessThan(
        harness.actionLog.indexOf(`open:${secKey}`)
      )
      expect(delivered).toContainEqual({ ptyId: 'pty-1', target: secKey, data: 'ls\n' })
      await vi.waitFor(() => {
        expect(mainWin.webContents.sent).toContainEqual({
          channel: OWNERSHIP_HELD_INPUT_SETTLED_CHANNEL,
          payload: { ackId: 'ack-1', accepted: true }
        })
        expect(getWindowOwnershipReader()?.ownerOf(wsId)).toBe(secKey)
      })
      expect(mainWin.webContents.sent.some((m) => m.channel === 'ownership:changed')).toBe(true)

      onReleased?.(
        { sender: mainWin.webContents },
        {
          transferId,
          heldInput: { 'pty-1': [{ data: 'pwd\n', inputKind: 'driving', ackId: 'ack-late' }] }
        }
      )
      await vi.waitFor(() => {
        expect(delivered).toContainEqual({ ptyId: 'pty-1', target: secKey, data: 'pwd\n' })
        expect(mainWin.webContents.sent).toContainEqual({
          channel: OWNERSHIP_HELD_INPUT_SETTLED_CHANNEL,
          payload: { ackId: 'ack-late', accepted: true }
        })
      })

      const origSecSend = secWin.webContents.send
      secWin.webContents.send = (channel: string, payload: unknown) => {
        origSecSend(channel, payload)
        if (channel === 'ownership:release') {
          onReleased?.(
            { sender: secWin.webContents },
            { transferId: transferIdOf(payload), heldInput: {} }
          )
        }
      }
      const closeEv = { defaultPrevented: false, preventDefault: vi.fn() }
      secWin.emit('close', closeEv)
      expect(closeEv.preventDefault).toHaveBeenCalledTimes(1)
      await vi.waitFor(() => {
        expect(secWin.isDestroyed()).toBe(true)
        expect(getWindowOwnershipReader()?.ownerOf(wsId)).toBe(MAIN_WINDOW_KEY)
      })

      const claim2 = runtime.windowOwnership.claim(
        { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: wsKey },
        'new-window',
        { cause: 'user' }
      )
      await vi.waitFor(() => expect(harness.openedWindows.size).toBe(2))
      const [secKey2, secWin2] = [...harness.openedWindows.entries()][1]!
      runtime.noteWindowLayoutSubscriptionOpened(secKey2)
      expect((await claim2).ok).toBe(true)

      expect(coreIpc.syntheticSenderCount()).toBe(0)
      const closeErr = vi
        .spyOn(runtime.windowOwnership, 'handleWindowClosing')
        .mockRejectedValueOnce(new Error('close failed'))
      secWin2.emit('close', { defaultPrevented: false, preventDefault: vi.fn() })
      await vi.waitFor(() =>
        expect(secWin2.webContents.sent).toContainEqual({
          channel: 'ownership:moveFailed',
          payload: {
            workspaces: [],
            targetWindowKey: MAIN_WINDOW_KEY,
            reason: 'close_transfer_failed'
          }
        })
      )
      expect(secWin2.isDestroyed()).toBe(false)
      closeErr.mockRestore()

      backendRpc.close()
      mainRpc.close()
      secWin2.emit('close', { defaultPrevented: false, preventDefault: vi.fn() })
      await vi.waitFor(() => expect(secWin2.isDestroyed()).toBe(true))
    } finally {
      backendHost.dispose()
      visibility.dispose()
      bridge.dispose()
      forwarder.dispose()
      coreIpc.dispose()
      mainRpc.close()
      backendRpc.close()
      mainWin.destroy()
    }
  })
})
