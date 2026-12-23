import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, IpcMainEvent, IpcMainInvokeEvent } from 'electron'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  WINDOW_OWNERSHIP_PAYLOAD_VERSION,
  workspaceIdentityOf,
  type WindowFolds,
  type WindowOwnershipPayload,
  type WindowOwnershipSnapshot,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import {
  OWNERSHIP_HELD_INPUT_SETTLED_CHANNEL,
  type OtherWindowTabOverview
} from '../../../shared/window-ownership/window-ownership-contracts'
import type { MainHeldPtyInputSegment } from '../../ipc/pty/delivery/pty-window-holder-bridge'
import { registerAppWindow, resetAppWindowRegistryForTests } from '../app-window-registry'
import type { SecondaryAppWindowKind } from '../window-list/window-list-types'

const harness = vi.hoisted(
  (): {
    ipcHandlers: Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>
    ipcListeners: Map<string, Set<(event: IpcMainEvent, ...args: unknown[]) => void>>
    openedWindows: Map<string, { window: FakeWindow; title: string }>
    restoreFilters: Set<(record: { windowKey: string; kind: SecondaryAppWindowKind }) => unknown>
    secondaryOpeners: Map<SecondaryAppWindowKind, (planned: unknown) => BrowserWindow | null>
    folds: Map<string, WindowFolds>
  } => ({
    folds: new Map(),
    ipcHandlers: new Map(),
    ipcListeners: new Map(),
    openedWindows: new Map(),
    restoreFilters: new Set(),
    secondaryOpeners: new Map()
  })
)

class FakeWebContents extends EventEmitter {
  static nextId = 500
  readonly id = FakeWebContents.nextId++
  destroyed = false
  crashed = false
  sent: { channel: string; payload: unknown }[] = []
  isDestroyed = (): boolean => this.destroyed
  isCrashed = (): boolean => this.crashed
  send = (channel: string, payload: unknown): void => {
    this.sent.push({ channel, payload })
  }
}

class FakeWindow extends EventEmitter {
  static nextId = 10
  readonly id = FakeWindow.nextId++
  readonly webContents = new FakeWebContents()
  destroyed = false
  focused = false
  minimized = false
  isDestroyed = (): boolean => this.destroyed
  isFocused = (): boolean => this.focused
  isMinimized = (): boolean => this.minimized
  restore = (): void => {
    this.minimized = false
  }
  show = (): void => {}
  showInactive = (): void => {}
  focus = (): void => {
    this.focused = true
  }
  getNormalBounds = () => ({ x: 10, y: 20, width: 1000, height: 700 })
  getBounds = () => ({ x: 10, y: 20, width: 1000, height: 700 })
  destroy = (): void => {
    if (this.destroyed) {
      return
    }
    this.destroyed = true
    this.webContents.destroyed = true
    this.emit('closed')
    this.webContents.emit('destroyed')
  }
}

function asBrowserWindow(win: FakeWindow): BrowserWindow {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise only the BrowserWindow subset implemented on FakeWindow
  return win as unknown as BrowserWindow
}
function asIpcInvokeEvent(sender: FakeWebContents): IpcMainInvokeEvent {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: IPC handlers only access event.sender on FakeWebContents
  return { sender } as unknown as IpcMainInvokeEvent
}
function asIpcEvent(sender: FakeWebContents): IpcMainEvent {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: IPC listeners only access event.sender on FakeWebContents
  return { sender } as unknown as IpcMainEvent
}

vi.mock('electron', () => ({
  BrowserWindow: { getFocusedWindow: () => null },
  ipcMain: {
    handle: (channel: string, fn: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) => {
      harness.ipcHandlers.set(channel, fn)
    },
    removeHandler: (channel: string) => {
      harness.ipcHandlers.delete(channel)
    },
    on: (channel: string, fn: (event: IpcMainEvent, ...args: unknown[]) => void) => {
      const set = harness.ipcListeners.get(channel) ?? new Set()
      set.add(fn)
      harness.ipcListeners.set(channel, set)
    },
    removeListener: (channel: string, fn: (event: IpcMainEvent, ...args: unknown[]) => void) => {
      harness.ipcListeners.get(channel)?.delete(fn)
    },
    removeAllListeners: (channel: string) => {
      harness.ipcListeners.delete(channel)
    }
  }
}))
vi.mock('../../i18n/main-i18n', () => ({
  translateMain: (_key: string, fallback: string, vars?: Record<string, string>) =>
    vars ? fallback.replace('{{title}}', vars.title ?? '') : fallback
}))
vi.mock('../app-window-factory', () => ({
  openAppWindow: (opts: {
    kind: SecondaryAppWindowKind
    windowKey: string
    title: () => string
  }) => {
    const win = new FakeWindow()
    registerAppWindow(asBrowserWindow(win), {
      kind: opts.kind,
      restore: 'window-list',
      windowKey: opts.windowKey
    })
    harness.openedWindows.set(opts.windowKey, { window: win, title: opts.title() })
    return asBrowserWindow(win)
  }
}))
vi.mock('../../browser/guest-lifecycle/browser-main-window-readiness', () => ({
  watchBrowserWindowReadiness: vi.fn()
}))
vi.mock('../window-list/app-window-list-coordinator', () => ({
  appWindowList: {
    setWindowPayload: vi.fn(),
    registerRestoreFilter: (
      filter: (record: { windowKey: string; kind: SecondaryAppWindowKind }) => unknown
    ) => {
      harness.restoreFilters.add(filter)
      return () => {
        harness.restoreFilters.delete(filter)
      }
    },
    registerSecondaryWindowOpener: (
      kind: SecondaryAppWindowKind,
      opener: (planned: unknown) => BrowserWindow | null
    ) => {
      harness.secondaryOpeners.set(kind, opener)
      return () => {
        harness.secondaryOpeners.delete(kind)
      }
    },
    ui: {
      get: (windowKey: string) => harness.folds.get(windowKey),
      seed: (windowKey: string, ui: WindowFolds) => harness.folds.set(windowKey, ui),
      clear: vi.fn(),
      update: vi.fn()
    }
  }
}))

import { createDesktopWindowHost } from './desktop-window-host'
import type { DesktopWindowOwnershipCore } from './desktop-window-ownership-core'
import { parseSerializableOwnershipReleaseResponse } from './ownership-release-response-parser'

const HOST = LOCAL_EXECUTION_HOST_ID
const WS_1 = 'repo-a::/work/a1'
const ID_1 = workspaceIdentityOf(HOST, WS_1)
const RESTORED_PAYLOAD: WindowOwnershipPayload = {
  v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
  claims: [{ kind: 'workspace', hostId: HOST, workspaceKey: WS_1 }],
  view: { activeWorkspace: null, activeRepoId: null }
}

function createFakeCore() {
  const closedKeys: string[] = []
  const unregisteredKeys: string[] = []
  const crashedEvents: { windowKey: string; rendererId: number | null | undefined }[] = []
  const lateHeldInputs: {
    ptyId: string
    segments: readonly MainHeldPtyInputSegment[]
    workspaces: ReadonlySet<WorkspaceIdentity>
  }[] = []
  const snapshot: WindowOwnershipSnapshot = {
    claims: [
      { windowKey: 'win-sec-1', claims: [{ kind: 'workspace', hostId: HOST, workspaceKey: WS_1 }] }
    ],
    ownerByWorkspace: { [ID_1]: 'win-sec-1' },
    splitByWorkspace: {}
  }
  const otherTabs: OtherWindowTabOverview[] = [
    {
      windowKey: 'win-sec-1',
      hostId: HOST,
      workspaceKey: WS_1,
      tabId: 'tab-1',
      entityId: 'pty-1',
      groupId: 'grp-1',
      contentType: 'terminal',
      title: 'Shell',
      createdAt: 100
    }
  ]

  const core: DesktopWindowOwnershipCore = {
    ownerOf: () => MAIN_WINDOW_KEY,
    ownerOfTab: () => MAIN_WINDOW_KEY,
    hasNonMainOwners: () => true,
    isWindowClosing: () => false,
    isTransferring: () => false,
    currentClaimsSnapshot: () => snapshot,
    claimsSnapshot: async () => snapshot,
    listOtherWindowTabs: async () => otherTabs,
    handleWindowClosing: async (windowKey) => {
      closedKeys.push(windowKey)
      return true
    },
    handleWindowUnregistered: (windowKey) => {
      unregisteredKeys.push(windowKey)
    },
    handleWindowRendererGone: (windowKey, rendererId) => {
      crashedEvents.push({ windowKey, rendererId })
    },
    waitForOwnershipSettled: async () => {},
    waitUntilWindowReady: async () => true,
    deliverLateHeldInput: (ptyId, segments, workspaces) => {
      lateHeldInputs.push({ ptyId, segments, workspaces })
      for (const seg of segments) {
        seg.onSettled?.(true)
      }
    },
    restoredWindow: (windowKey) =>
      windowKey === 'win-restored'
        ? { kind: 'workspace', payload: RESTORED_PAYLOAD, title: 'Restored Workspace' }
        : undefined,
    describeClaimsTitle: () => 'Fallback Title'
  }

  return { core, closedKeys, unregisteredKeys, crashedEvents, lateHeldInputs, snapshot, otherTabs }
}

describe('createDesktopWindowHost without OrcaRuntimeService', () => {
  beforeEach(() => {
    resetAppWindowRegistryForTests()
    harness.ipcHandlers.clear()
    harness.ipcListeners.clear()
    harness.openedWindows.clear()
    harness.restoreFilters.clear()
    harness.secondaryOpeners.clear()
    harness.folds.clear()
  })

  afterEach(() => {
    resetAppWindowRegistryForTests()
  })

  it('opens secondary windows, forwards close/unregister/crash to core, and routes IPC through core', async () => {
    const mainWin = new FakeWindow()
    registerAppWindow(asBrowserWindow(mainWin), {
      kind: 'main',
      restore: 'window-list',
      windowKey: MAIN_WINDOW_KEY
    })

    const {
      core,
      closedKeys,
      unregisteredKeys,
      crashedEvents,
      lateHeldInputs,
      snapshot,
      otherTabs
    } = createFakeCore()
    const host = createDesktopWindowHost({ core, nativeSettings: null, isQuitting: () => false })

    try {
      const opened = host.windows.openWindow(
        {
          kind: 'workspace',
          windowKey: 'win-sec-1',
          primaryClaim: { kind: 'workspace', hostId: HOST, workspaceKey: WS_1 }
        },
        'Override Title'
      )
      expect(opened).toBe(true)
      expect(host.windows.isLive('win-sec-1')).toBe(true)
      expect(host.windows.listRegisteredWindowKeys()).toEqual([MAIN_WINDOW_KEY, 'win-sec-1'])
      expect(harness.openedWindows.get('win-sec-1')?.title).toBe('Override Title — Orca')

      const secWin = harness.openedWindows.get('win-sec-1')!.window
      const fakeEvent = asIpcInvokeEvent(mainWin.webContents)
      expect(await harness.ipcHandlers.get('ownership:get')!(fakeEvent)).toEqual(snapshot)
      expect(await harness.ipcHandlers.get('ownership:listOtherWindowTabs')!(fakeEvent)).toEqual(
        otherTabs
      )

      const [restoreFilter] = [...harness.restoreFilters]
      expect(restoreFilter!({ windowKey: 'win-restored', kind: 'workspace' })).toEqual({
        restorable: true,
        payload: RESTORED_PAYLOAD
      })

      const releasePromise = host.windows.requestRelease(
        'win-sec-1',
        { transferId: 'tx-1', workspaces: [ID_1] },
        5_000
      )
      const [onReleased] = [...(harness.ipcListeners.get('ownership:released') ?? [])]
      const secEvent = asIpcEvent(secWin.webContents)
      onReleased!(secEvent, { transferId: 'tx-1', heldInput: {} })
      expect(await releasePromise).toEqual({ transferId: 'tx-1', heldInput: {} })

      onReleased!(secEvent, {
        transferId: 'tx-1',
        heldInput: { 'pty-1': [{ data: 'ls\n', inputKind: 'driving', ackId: 'ack-1' }] }
      })
      expect(lateHeldInputs).toHaveLength(1)
      expect(lateHeldInputs[0]!.ptyId).toBe('pty-1')
      expect(secWin.webContents.sent).toContainEqual({
        channel: OWNERSHIP_HELD_INPUT_SETTLED_CHANNEL,
        payload: { ackId: 'ack-1', accepted: true }
      })

      secWin.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 })
      expect(crashedEvents).toEqual([{ windowKey: 'win-sec-1', rendererId: secWin.webContents.id }])

      const closeEvent = { defaultPrevented: false, preventDefault: vi.fn() }
      secWin.emit('close', closeEvent)
      expect(closeEvent.preventDefault).toHaveBeenCalledTimes(1)
      await vi.waitFor(() => {
        expect(closedKeys).toEqual(['win-sec-1'])
        expect(secWin.isDestroyed()).toBe(true)
        expect(unregisteredKeys).toEqual(['win-sec-1'])
      })
    } finally {
      host.dispose()
    }

    expect(harness.ipcHandlers.size).toBe(0)
    expect(harness.restoreFilters.size).toBe(0)
  })

  it('starts a new window folded as its source was, and tells main once how a closed one was', () => {
    const mainWin = new FakeWindow()
    registerAppWindow(asBrowserWindow(mainWin), {
      kind: 'main',
      restore: 'window-list',
      windowKey: MAIN_WINDOW_KEY
    })
    const { core, snapshot } = createFakeCore()
    const host = createDesktopWindowHost({
      core: { ...core, ownerOf: () => 'win-source' },
      nativeSettings: null,
      isQuitting: () => false
    })
    const sent = () => mainWin.webContents.sent.at(-1)?.payload
    try {
      const chats = { 'local/crew/one': 'folded' } as const
      harness.folds.set('win-source', {
        collapsedGroups: ['project:repo:a', 'projects-section', 'bots', 'all'],
        botChatFolds: chats
      })
      host.windows.openWindow({
        kind: 'workspace',
        windowKey: 'win-sec-1',
        primaryClaim: { kind: 'workspace', hostId: HOST, workspaceKey: WS_1 }
      })
      const started = harness.folds.get('win-sec-1')
      expect(started?.collapsedGroups).toEqual(['project:repo:a'])
      expect(started?.botChatFolds).toEqual({})
      host.windows.broadcastChanged(snapshot)

      const left = { collapsedGroups: ['project-group:g'], botChatFolds: chats }
      harness.folds.set('win-sec-1', left)
      host.windows.closeWindow('win-sec-1')
      harness.folds.delete('win-sec-1')
      const home = { claims: [], ownerByWorkspace: {} }
      host.windows.broadcastChanged(home)
      expect(sent()).toEqual({ ...home, foldsByWindow: { 'win-sec-1': left } })
      host.windows.broadcastChanged(home)
      expect(sent()).toEqual(home)

      host.windows.selectWorkspace?.(MAIN_WINDOW_KEY, { hostId: HOST, workspaceKey: WS_1 })
      expect(sent()).toMatchObject({ worktreeId: WS_1, keepFolds: true })
    } finally {
      host.dispose()
    }
  })

  it('parses serializable ownership release responses without Electron WebContents', () => {
    expect(parseSerializableOwnershipReleaseResponse(null)).toBeNull()
    expect(parseSerializableOwnershipReleaseResponse({ transferId: '' })).toBeNull()
    expect(
      parseSerializableOwnershipReleaseResponse({
        transferId: 'tx-9',
        flushIncomplete: true,
        heldInput: {
          'pty-str': 'echo hi\n',
          'pty-arr': [
            { data: 'a', inputKind: 'driving', ackId: 'ack-9' },
            { data: '', inputKind: 'driving' },
            { data: 'b', inputKind: 'bad-kind' },
            { data: 'c', inputKind: 'query-reply' }
          ]
        }
      })
    ).toEqual({
      transferId: 'tx-9',
      flushIncomplete: true,
      heldInput: {
        'pty-str': [{ data: 'echo hi\n', inputKind: 'driving' }],
        'pty-arr': [
          { data: 'a', inputKind: 'driving', ackId: 'ack-9' },
          { data: 'c', inputKind: 'query-reply' }
        ]
      }
    })
  })
})
