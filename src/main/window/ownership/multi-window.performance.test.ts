// Multi-window P9 perf contract: guards O(1) main-process fan-out across N open windows (layout
// frames, PTY output delivery, hidden-output batching, and title-status sync) plus the S1 boot-stall
// regression where an unanswered sync IPC blocked secondary renderer first paint for 5-20 s.
import { EventEmitter } from 'node:events'
import type { BrowserWindow, IpcMainEvent } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type IpcListener = (...args: unknown[]) => void

const { mockIpcMain } = vi.hoisted(() => {
  const listenersByChannel = new Map<string, IpcListener[]>()
  return {
    mockIpcMain: {
      on(channel: string, listener: IpcListener): void {
        const list = listenersByChannel.get(channel) ?? []
        list.push(listener)
        listenersByChannel.set(channel, list)
      },
      removeListener(channel: string, listener: IpcListener): void {
        const list = listenersByChannel.get(channel)
        if (!list) {
          return
        }
        const next = list.filter((entry) => entry !== listener)
        if (next.length === 0) {
          listenersByChannel.delete(channel)
        } else {
          listenersByChannel.set(channel, next)
        }
      },
      removeAllListeners(): void {
        listenersByChannel.clear()
      },
      listenerCount(channel: string): number {
        return listenersByChannel.get(channel)?.length ?? 0
      },
      emit(channel: string, ...args: unknown[]): void {
        const snapshot = (listenersByChannel.get(channel) ?? []).slice()
        for (const listener of snapshot) {
          listener(...args)
        }
      }
    }
  }
})

vi.mock('electron', () => ({
  ipcMain: mockIpcMain
}))

vi.mock(
  '../../../shared/workspace-layout/client-views/workspace-layout-group-projection',
  async (load) => {
    const actual = await load<{ projectLayoutGroups: typeof projectLayoutGroups }>()
    return { ...actual, projectLayoutGroups: vi.fn(actual.projectLayoutGroups) }
  }
)

import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import {
  NATIVE_CHAT_VISUAL_GUEST_THEME_PUBLISH,
  NATIVE_CHAT_VISUAL_GUEST_THEME_READ
} from '../../../shared/native-chat/visuals/native-chat-visual-shell'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf
} from '../../../shared/window-ownership/window-claims'
import { projectLayoutGroups } from '../../../shared/workspace-layout/client-views/workspace-layout-group-projection'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutStreamEvent } from '../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import { installNativeChatVisualGuestTheme } from '../../host/native-chat-visual-guest-theme'
import { sendPtyHiddenOutputActivity } from '../../ipc/pty/delivery/payload'
import {
  disposeActivePtyWindowHolders,
  movePtyToWindow
} from '../../ipc/pty/delivery/pty-window-holder'
import { FakeWindow, setupHarness } from '../../ipc/pty/delivery/pty-window-holder-test-harness'
import { setPtyHostBindings } from '../../ipc/pty/pty-host-bindings'
import { disposePtyIpc } from '../../ipc/pty/register-handlers'
import {
  WindowLayoutSubscriptionPool,
  type LayoutListener
} from '../../runtime/terminal/surface/window-layout-subscription-pool'
import { WindowTitleStatusCoordinator } from '../window-title-status'

function makeLayout(worktreeId: string): PublishedWorkspaceLayout {
  return {
    worktreeId,
    groups: [{ id: `group-${worktreeId}`, tabIds: [] }],
    tabs: [],
    editorFiles: [],
    browserTabs: []
  }
}

type FakeMainFrame = { readonly kind: 'main-frame' }

type FakeWebContentsLike = EventEmitter & {
  id: number
  mainFrame: FakeMainFrame
  isDestroyed: () => boolean
  destroy: () => void
  hostWebContents?: FakeWebContentsLike
  getType?: () => string
}

function makeFakeBrowserWindow(): {
  window: BrowserWindow
  contents: FakeWebContentsLike
} {
  const mainFrame: FakeMainFrame = { kind: 'main-frame' }
  let destroyed = false
  const contents: FakeWebContentsLike = Object.assign(new EventEmitter(), {
    id: Math.floor(Math.random() * 1_000_000),
    mainFrame,
    isDestroyed: () => destroyed,
    destroy: () => {
      destroyed = true
      contents.emit('destroyed')
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: installNativeChatVisualGuestTheme only reads window.webContents.
  const window = { webContents: contents } as unknown as BrowserWindow
  return { window, contents }
}

function makeSyncEvent(
  sender: FakeWebContentsLike,
  senderFrame: FakeMainFrame
): IpcMainEvent & { returnValue: unknown } {
  const event = { sender, senderFrame, returnValue: undefined }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: theme IPC handlers inspect sender, senderFrame, and returnValue on the fake event.
  return event as unknown as IpcMainEvent & { returnValue: unknown }
}

describe('multi-window main-process performance contracts (P9)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    disposePtyIpc()
    disposeActivePtyWindowHolders()
    setPtyHostBindings({})
    mockIpcMain.removeAllListeners()
  })

  it('delivers workspace layout frames only to the owning window across 5 open windows', () => {
    const baseListeners = new Set<LayoutListener>()
    const layouts = new Map<string, PublishedWorkspaceLayout>()
    const ownerByKey = new Map<string, string>([
      ['ws-main', MAIN_WINDOW_KEY],
      ['ws-win-2', 'win-2'],
      ['ws-win-3', 'win-3'],
      ['ws-win-4', 'win-4'],
      ['ws-win-5', 'win-5']
    ])
    for (const key of ownerByKey.keys()) {
      layouts.set(key, makeLayout(key))
    }

    const pool = new WindowLayoutSubscriptionPool({
      epoch: 'epoch-1',
      getShownLayout: (key) => layouts.get(key),
      homeHostId: () => LOCAL_EXECUTION_HOST_ID,
      logFailure: () => {}
    })

    const receivedByWindow = new Map<string, WorkspaceLayoutStreamEvent[]>()
    const unsubs: (() => void)[] = []
    for (const windowKey of [MAIN_WINDOW_KEY, 'win-2', 'win-3', 'win-4', 'win-5']) {
      const events: WorkspaceLayoutStreamEvent[] = []
      receivedByWindow.set(windowKey, events)
      const sub = pool.subscribe(
        {
          windowKey,
          shareOf: (key) =>
            (ownerByKey.get(key) ?? MAIN_WINDOW_KEY) === windowKey
              ? { kind: 'all' }
              : { kind: 'none' },
          onEvent: (event) => events.push(event)
        },
        (listener) => {
          baseListeners.add(listener)
          return {
            snapshot: [...layouts.entries()].map(([key, layout]) => ({ key, layout })),
            seq: 1,
            epoch: 'epoch-1',
            unsubscribe: () => {
              baseListeners.delete(listener)
            }
          }
        }
      )
      unsubs.push(sub.unsubscribe)
    }

    // Emit 50 workspace layout updates for ws-win-3; only win-3 may receive frames.
    for (let seq = 2; seq <= 51; seq += 1) {
      const next = makeLayout('ws-win-3')
      layouts.set('ws-win-3', next)
      const frame: WorkspaceLayoutStreamEvent = {
        type: 'workspace',
        key: 'ws-win-3',
        layout: next,
        seq
      }
      for (const listener of baseListeners) {
        listener(frame)
      }
    }

    expect(receivedByWindow.get('win-3')).toHaveLength(50)
    expect(receivedByWindow.get(MAIN_WINDOW_KEY)).toHaveLength(0)
    expect(receivedByWindow.get('win-2')).toHaveLength(0)
    expect(receivedByWindow.get('win-4')).toHaveLength(0)
    expect(receivedByWindow.get('win-5')).toHaveLength(0)

    for (const unsubscribe of unsubs) {
      unsubscribe()
    }
    expect(pool.size).toBe(0)
  })

  it('re-projects nothing on a title or status tick in a workspace split across two windows', () => {
    const terminal = (id: string): PublishedWorkspaceLayout['tabs'][number] => ({
      id,
      kind: 'terminal',
      entityId: id,
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      createdAt: 1,
      customTitle: null,
      color: null,
      terminal: {
        root: { type: 'leaf' as const, leafId: `${id}-leaf` },
        panes: [{ leafId: `${id}-leaf` }]
      }
    })
    const layout: PublishedWorkspaceLayout = {
      worktreeId: 'ws',
      groups: [
        { id: 'gA', tabIds: ['tA'] },
        { id: 'gB', tabIds: ['tB'] }
      ],
      groupLayout: {
        type: 'split',
        direction: 'horizontal',
        ratio: 0.5,
        first: { type: 'leaf', groupId: 'gA' },
        second: { type: 'leaf', groupId: 'gB' }
      },
      tabs: [terminal('tA'), terminal('tB')],
      editorFiles: [],
      browserTabs: []
    }
    const pool = new WindowLayoutSubscriptionPool({
      epoch: 'epoch-1',
      getShownLayout: () => layout,
      homeHostId: () => LOCAL_EXECUTION_HOST_ID,
      logFailure: () => {}
    })
    const baseListeners = new Set<LayoutListener>()
    const received = new Map<string, number>()
    for (const [windowKey, groupId] of [
      [MAIN_WINDOW_KEY, 'gA'],
      ['tab-window', 'gB']
    ] as const) {
      const groupIds = new Set([groupId])
      received.set(windowKey, 0)
      pool.subscribe(
        {
          windowKey,
          shareOf: () => ({ kind: 'groups', groupIds }),
          onEvent: () => received.set(windowKey, received.get(windowKey)! + 1)
        },
        (listener) => {
          baseListeners.add(listener)
          return {
            snapshot: [{ key: 'ws', layout }],
            seq: 1,
            epoch: 'epoch-1',
            unsubscribe: () => {}
          }
        }
      )
    }
    vi.mocked(projectLayoutGroups).mockClear()

    for (let seq = 2; seq <= 201; seq += 1) {
      const tabId = seq % 2 ? 'tA' : 'tB'
      const frame: WorkspaceLayoutStreamEvent = {
        type: 'records',
        epoch: 'epoch-1',
        seq,
        workspaces: [
          {
            key: 'ws',
            change: 'records',
            paneTrees: {
              set: [
                {
                  tabId,
                  root: { type: 'leaf', leafId: `${tabId}-leaf` },
                  panes: [{ leafId: `${tabId}-leaf`, liveTitle: `tick ${seq}` }]
                }
              ]
            },
            bindings: {
              set: [{ leafId: `${tabId}-leaf`, status: seq % 4 < 2 ? 'starting' : 'held' }]
            }
          }
        ]
      }
      for (const listener of baseListeners) {
        listener(frame)
      }
    }

    expect(projectLayoutGroups).not.toHaveBeenCalled()
    expect(received.get(MAIN_WINDOW_KEY)).toBe(100)
    expect(received.get('tab-window')).toBe(100)
  })

  it('routes PTY output chunks only to the holding window and batches hidden activity across 5 windows', () => {
    const secondaries = [new FakeWindow(), new FakeWindow(), new FakeWindow(), new FakeWindow()]
    const { ipc, main, session } = setupHarness(secondaries)
    ipc.emitFrom(main.webContents, 'pty:rendererDispatcherReady')
    for (const win of secondaries) {
      ipc.emitFrom(win.webContents, 'pty:rendererDispatcherReady')
    }

    const holder = secondaries[2]
    expect(movePtyToWindow('pty-stream', holder.asDelivery())).toBe(true)
    expect(movePtyToWindow('pty-hidden-1', holder.asDelivery())).toBe(true)
    expect(movePtyToWindow('pty-hidden-2', holder.asDelivery())).toBe(true)

    for (let i = 0; i < 60; i += 1) {
      session.acceptPtyDataForRenderer({ id: 'pty-stream', data: `chunk-${i}\n` }, 8)
      session.flushPendingData()
    }

    expect(holder.webContents.sentOn('pty:data')).toHaveLength(60)
    expect(main.webContents.sentOn('pty:data')).toHaveLength(0)
    expect(secondaries[0].webContents.sentOn('pty:data')).toHaveLength(0)
    expect(secondaries[1].webContents.sentOn('pty:data')).toHaveLength(0)
    expect(secondaries[3].webContents.sentOn('pty:data')).toHaveLength(0)

    // 40 hidden output notices across 2 PTYs in one window coalesce into a single batched IPC send.
    for (let i = 0; i < 20; i += 1) {
      sendPtyHiddenOutputActivity(session, 'pty-hidden-1')
      sendPtyHiddenOutputActivity(session, 'pty-hidden-2')
    }
    vi.advanceTimersByTime(250)

    expect(holder.webContents.sentOn('pty:hiddenOutputActivity')).toHaveLength(1)
    expect(main.webContents.sentOn('pty:hiddenOutputActivity')).toHaveLength(0)
    expect(secondaries[0].webContents.sentOn('pty:hiddenOutputActivity')).toHaveLength(0)
  })

  it('keeps sync visual-guest-theme IPC listeners O(1) across windows and answers unregistered senders immediately', () => {
    const opened = Array.from({ length: 5 }, () => makeFakeBrowserWindow())
    for (const entry of opened) {
      installNativeChatVisualGuestTheme(entry.window)
    }

    // One shared ipcMain listener per channel regardless of open window count.
    expect(mockIpcMain.listenerCount(NATIVE_CHAT_VISUAL_GUEST_THEME_PUBLISH)).toBe(1)
    expect(mockIpcMain.listenerCount(NATIVE_CHAT_VISUAL_GUEST_THEME_READ)).toBe(1)

    // S1 regression guard: an unregistered/companion sender must still get event.returnValue set synchronously.
    const unknownSender = makeFakeBrowserWindow()
    const publishEvent = makeSyncEvent(unknownSender.contents, unknownSender.contents.mainFrame)
    mockIpcMain.emit(NATIVE_CHAT_VISUAL_GUEST_THEME_PUBLISH, publishEvent, {
      colorScheme: 'dark',
      tokens: {}
    })
    expect(publishEvent.returnValue).toBeNull()

    const readEvent = makeSyncEvent(
      Object.assign(unknownSender.contents, {
        hostWebContents: unknownSender.contents,
        getType: () => 'webview'
      }),
      unknownSender.contents.mainFrame
    )
    mockIpcMain.emit(NATIVE_CHAT_VISUAL_GUEST_THEME_READ, readEvent)
    expect(readEvent.returnValue).toBeNull()

    // Closing all windows removes both shared listeners with zero leakage.
    for (const entry of opened) {
      entry.contents.destroy()
    }
    expect(mockIpcMain.listenerCount(NATIVE_CHAT_VISUAL_GUEST_THEME_PUBLISH)).toBe(0)
    expect(mockIpcMain.listenerCount(NATIVE_CHAT_VISUAL_GUEST_THEME_READ)).toBe(0)
  })

  it('updates only the affected window title without rescanning base titles on repeated status transitions', () => {
    const wsMain = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'repo-a::/main')
    const wsWin2 = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'repo-a::/win2')
    const wsWin3 = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'repo-b::/win3')
    const owners = new Map([
      [wsMain, MAIN_WINDOW_KEY],
      [wsWin2, 'win-2'],
      [wsWin3, 'win-3']
    ])

    let baseTitleReads = 0
    const titleWrites = new Map<string, number>()
    const coordinator = new WindowTitleStatusCoordinator({
      ownerOf: (ws) => owners.get(ws) ?? MAIN_WINDOW_KEY,
      listFullWindowKeys: () => [MAIN_WINDOW_KEY, 'win-2', 'win-3'],
      getBaseTitle: (windowKey) => {
        baseTitleReads += 1
        return `Title-${windowKey}`
      },
      setWindowTitle: (windowKey) => {
        titleWrites.set(windowKey, (titleWrites.get(windowKey) ?? 0) + 1)
      }
    })

    // 50 transitions on win-2's pane: base title is cached after 1 read, and unrelated windows get 0 writes.
    for (let i = 0; i < 50; i += 1) {
      coordinator.recordPaneStatus('pane-win2', wsWin2, i % 2 === 0 ? 'working' : 'attention')
    }

    expect(baseTitleReads).toBe(1)
    expect(titleWrites.get('win-2')).toBe(50)
    expect(titleWrites.get(MAIN_WINDOW_KEY) ?? 0).toBe(0)
    expect(titleWrites.get('win-3') ?? 0).toBe(0)
  })
})
